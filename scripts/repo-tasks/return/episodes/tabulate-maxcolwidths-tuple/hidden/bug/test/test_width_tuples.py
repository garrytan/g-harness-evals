"""Width options given as tuples (hidden bug tests, from the upstream regression test)."""

from tabulate import tabulate
from common import assert_equal


def test_maxcolwidths_accepts_list_or_tuple():
    "Regression: maxcolwidths can accept a list or a tuple"
    table = [["lorem ipsum dolor sit amet"] * 3]
    expected = "\n".join(
        [
            "+-------------+----------+----------------------------+",
            "| lorem ipsum | lorem    | lorem ipsum dolor sit amet |",
            "| dolor sit   | ipsum    |                            |",
            "| amet        | dolor    |                            |",
            "|             | sit amet |                            |",
            "+-------------+----------+----------------------------+",
        ]
    )
    result = tabulate(table, tablefmt="grid", maxcolwidths=[12, 8])
    assert_equal(expected, result)
    result = tabulate(table, tablefmt="grid", maxcolwidths=(12, 8))
    assert_equal(expected, result)


def test_maxcolwidths_tuple_for_every_column():
    "Regression: a tuple with one width per column wraps like the same list"
    table = [["lorem ipsum dolor sit amet", "consectetur adipiscing", 42]]
    widths = (11, 12, None)
    assert_equal(
        tabulate(table, tablefmt="grid", maxcolwidths=list(widths)),
        tabulate(table, tablefmt="grid", maxcolwidths=widths),
    )
    assert "| lorem ipsum |" in tabulate(table, tablefmt="grid", maxcolwidths=widths)
