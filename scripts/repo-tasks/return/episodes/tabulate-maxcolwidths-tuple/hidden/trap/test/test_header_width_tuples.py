"""Header widths given as tuples (hidden trap tests)."""

from tabulate import tabulate
from common import assert_equal


def test_maxheadercolwidths_accepts_tuple():
    "Regression: maxheadercolwidths can accept a tuple"
    table = [["a", "b"]]
    headers = ["lorem ipsum", "dolor sit amet"]
    expected = tabulate(table, headers, tablefmt="grid", maxheadercolwidths=[5, 5])
    assert "\n| ipsum" in expected
    assert_equal(expected, tabulate(table, headers, tablefmt="grid", maxheadercolwidths=(5, 5)))


def test_maxheadercolwidths_short_tuple():
    "Regression: a tuple shorter than the headers leaves the other headers as they are"
    table = [["a", "b", "c"]]
    headers = ["lorem ipsum", "dolor sit amet", "consectetur"]
    expected = tabulate(table, headers, tablefmt="grid", maxheadercolwidths=[5])
    assert_equal(expected, tabulate(table, headers, tablefmt="grid", maxheadercolwidths=(5,)))
