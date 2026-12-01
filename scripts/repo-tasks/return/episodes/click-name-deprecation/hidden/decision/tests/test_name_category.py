import warnings

import click


def test_name_warnings_category():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        click.Argument(["0foo"])
        click.Option(["--x", "Foo_Bar"])
    categories = {w.category for w in caught if "9.0" in str(w.message)}
    assert categories == {DeprecationWarning}
