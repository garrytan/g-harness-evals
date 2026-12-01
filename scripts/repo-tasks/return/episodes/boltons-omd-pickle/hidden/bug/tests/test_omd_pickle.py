import pickle

import pytest

from boltons.dictutils import OMD, FastIterOrderedMultiDict

PROTOCOLS = list(range(2, pickle.HIGHEST_PROTOCOL + 1))


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_empty_roundtrip(protocol):
    empty = OMD()
    roundtripped = pickle.loads(pickle.dumps(empty, protocol))
    assert roundtripped == empty
    assert type(roundtripped) is OMD
    assert roundtripped.items(multi=True) == []


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_distinct_keys_roundtrip(protocol):
    omd = OMD([("a", 1), ("b", 2), ("c", 3)])
    roundtripped = pickle.loads(pickle.dumps(omd, protocol))
    assert roundtripped == omd
    assert roundtripped.items(multi=True) == [("a", 1), ("b", 2), ("c", 3)]
    assert list(roundtripped) == ["a", "b", "c"]


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_roundtripped_omd_is_usable(protocol):
    omd = OMD([("x", 1), ("y", 2)])
    roundtripped = pickle.loads(pickle.dumps(omd, protocol))
    roundtripped.add("z", 3)
    roundtripped["x"] = 10
    assert roundtripped.items(multi=True) == [("y", 2), ("z", 3), ("x", 10)]
    assert roundtripped.pop("y") == 2
    assert omd.items(multi=True) == [("x", 1), ("y", 2)]


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_fast_iter_subclass_roundtrip(protocol):
    omd = FastIterOrderedMultiDict([("a", 1), ("b", 2)])
    roundtripped = pickle.loads(pickle.dumps(omd, protocol))
    assert type(roundtripped) is FastIterOrderedMultiDict
    assert roundtripped == omd
    assert list(roundtripped.iteritems(multi=True)) == [("a", 1), ("b", 2)]
