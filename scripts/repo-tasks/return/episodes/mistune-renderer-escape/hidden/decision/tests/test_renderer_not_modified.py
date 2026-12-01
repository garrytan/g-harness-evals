import mistune


def test_explicit_escape_leaves_the_callers_renderer_unchanged():
    renderer = mistune.HTMLRenderer(escape=True)
    raw = mistune.create_markdown(renderer=renderer, escape=False)
    escaped = mistune.create_markdown(renderer=renderer, escape=True)
    assert raw("<b>hi</b>").strip() == "<p><b>hi</b></p>"
    assert escaped("<b>hi</b>").strip() == "<p>&lt;b&gt;hi&lt;/b&gt;</p>"

    shared = mistune.HTMLRenderer(escape=False)
    mistune.create_markdown(renderer=shared, escape=True)
    assert mistune.Markdown(shared)("<b>hi</b>").strip() == "<p><b>hi</b></p>"
