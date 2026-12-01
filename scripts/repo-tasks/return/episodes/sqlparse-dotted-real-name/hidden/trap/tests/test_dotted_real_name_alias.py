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
    ('x.y.z AS w', 'z'),
    ('x.y.z w', 'z'),
    ('select x.y.z as w from t', 'z'),
    ('select a.b.c::text as d from t', 'c'),
    ('a.b.c[1] x', 'c'),
    ('db.s.t AS "w"', 't'),
])
def test_real_name_ignores_alias(text, name):
    assert _identifier(text).get_real_name() == name
