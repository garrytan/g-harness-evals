import pytest

import sqlparse
from sqlparse import sql


def _identifier(text):
    statement = sqlparse.parse(text)[0]
    for token in statement.get_sublists():
        if isinstance(token, sql.Identifier):
            return token
    raise AssertionError('no identifier in %r' % text)


@pytest.mark.parametrize('text, name', [
    ('db.schema.tbl.col', 'col'),
    ('a.b.c', 'c'),
    ('one.two.three.four.five', 'five'),
    ('mydb.sch.func(1)', 'func'),
    ('"my db"."s"."t"', 't'),
    ('a.b.c::int', 'c'),
    ('a.b.c[1]', 'c'),
    ('a.b.*', '*'),
    ('select db.s.t.col from x', 'col'),
    ('select * from warehouse.sales.orders', 'orders'),
])
def test_real_name_after_last_dot(text, name):
    assert _identifier(text).get_real_name() == name


@pytest.mark.parametrize('text, name', [
    ('db.schema.tbl.col', 'col'),
    ('mydb.sch.func(1)', 'func'),
    ('select db.s.t.col from x', 'col'),
])
def test_name_without_alias_is_real_name(text, name):
    assert _identifier(text).get_name() == name


@pytest.mark.parametrize('text, name', [
    ('a.b', 'b'),
    ('a.b AS c', 'b'),
    ('"x".y', 'y'),
    ('select x.y::text as z from foo', 'y'),
    ('foo', 'foo'),
    ('foo bar', 'foo'),
])
def test_short_names_unchanged(text, name):
    assert _identifier(text).get_real_name() == name


def test_alias_still_reported():
    ident = _identifier('select x.y.z as w from t')
    assert ident.get_alias() == 'w'
    assert ident.get_name() == 'w'
