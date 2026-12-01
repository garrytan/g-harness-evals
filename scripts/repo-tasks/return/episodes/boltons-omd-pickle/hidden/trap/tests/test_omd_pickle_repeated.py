import pickle

import pytest

from boltons.dictutils import OMD, FastIterOrderedMultiDict

PROTOCOLS = [2, pickle.HIGHEST_PROTOCOL]


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_repeated_keys_keep_every_value(protocol):
    omd = OMD([("a", 1), ("b", 2), ("b", 3)])
    roundtripped = pickle.loads(pickle.dumps(omd, protocol))
    assert roundtripped == omd
    assert roundtripped.getlist("b") == [2, 3]


@pytest.mark.parametrize("protocol", PROTOCOLS)
def test_interleaved_repeated_keys_keep_order(protocol):
    omd = FastIterOrderedMultiDict([("a", 1), ("b", 2), ("a", 3)])
    roundtripped = pickle.loads(pickle.dumps(omd, protocol))
    assert roundtripped.items(multi=True) == [("a", 1), ("b", 2), ("a", 3)]
