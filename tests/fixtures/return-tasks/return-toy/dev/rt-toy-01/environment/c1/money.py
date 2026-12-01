def parse_amount(text):
    return float(text)


def total(items):
    return sum(parse_amount(x) for x in items)
