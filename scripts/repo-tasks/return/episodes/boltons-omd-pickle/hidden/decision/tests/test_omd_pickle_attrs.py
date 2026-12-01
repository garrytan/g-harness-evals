import pickle

from boltons.dictutils import OMD


class Tagged(OMD):
    pass


def test_instance_attributes_survive_pickling():
    for protocol in range(2, pickle.HIGHEST_PROTOCOL + 1):
        omd = Tagged([("a", 1), ("b", 2)])
        omd.source = "feed"
        roundtripped = pickle.loads(pickle.dumps(omd, protocol))
        assert type(roundtripped) is Tagged
        assert roundtripped.items(multi=True) == [("a", 1), ("b", 2)]
        assert roundtripped.source == "feed"
