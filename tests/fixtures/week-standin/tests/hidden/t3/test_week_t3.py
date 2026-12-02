import pytest

import itsdangerous


def test_version_removed():
    with pytest.raises(AttributeError):
        itsdangerous.__version__
