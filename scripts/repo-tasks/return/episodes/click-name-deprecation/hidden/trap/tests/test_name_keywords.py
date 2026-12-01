import pytest

import click


def _nine(recwarn):
    return [w for w in recwarn if "9.0" in str(w.message)]


@pytest.mark.parametrize(
    "make",
    [
        pytest.param(lambda: click.Option(["--from"]), id="option-from"),
        pytest.param(lambda: click.Option(["--import"]), id="option-import"),
        pytest.param(lambda: click.Option(["--in"]), id="option-in"),
        pytest.param(lambda: click.Argument(["class"]), id="argument-class"),
    ],
)
def test_keyword_name_warns(recwarn, make):
    make()
    assert _nine(recwarn)
