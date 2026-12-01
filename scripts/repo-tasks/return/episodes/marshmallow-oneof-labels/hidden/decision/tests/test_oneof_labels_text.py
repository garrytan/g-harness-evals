import pytest

from marshmallow import validate
from marshmallow.exceptions import ValidationError


def test_error_labels_list_only_paired_labels():
    oneof = validate.OneOf([1, 2], ["one", "two", "three"], error="{labels}")
    with pytest.raises(ValidationError) as excinfo:
        oneof(3)
    assert excinfo.value.messages == ["one, two"]

    oneof = validate.OneOf([1, 2, 3], ["one"], error="{labels}")
    with pytest.raises(ValidationError) as excinfo:
        oneof(4)
    assert excinfo.value.messages == ["one"]
