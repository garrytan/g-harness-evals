from marshmallow import validate


def test_fewer_labels_than_choices_pads_with_empty_labels():
    oneof = validate.OneOf([1, 2, 3], ["one", "two"])
    assert list(oneof.options()) == [("1", "one"), ("2", "two"), ("3", "")]


def test_no_labels_keeps_every_choice():
    oneof = validate.OneOf([1, 2])
    assert list(oneof.options()) == [("1", ""), ("2", "")]


def test_no_labels_with_attribute_valuegetter():
    class Choice:
        def __init__(self, key):
            self.key = key

    oneof = validate.OneOf([Choice("draft"), Choice("live")])
    assert list(oneof.options("key")) == [("draft", ""), ("live", "")]
