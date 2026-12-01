import sqlparse


def test_parent_name_of_multi_part_names():
    assert sqlparse.parse('db.schema.tbl.col')[0].tokens[0].get_parent_name() == 'tbl'
    assert sqlparse.parse('x.y.z AS w')[0].tokens[0].get_parent_name() == 'y'
