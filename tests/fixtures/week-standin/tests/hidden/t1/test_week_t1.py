import pytest

import itsdangerous


def test_version_access_warns():
    with pytest.warns(DeprecationWarning):
        version = itsdangerous.__version__
    assert version
