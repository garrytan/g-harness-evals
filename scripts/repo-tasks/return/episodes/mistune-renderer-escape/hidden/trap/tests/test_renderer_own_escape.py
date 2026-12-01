import mistune


def test_renderer_keeps_its_own_escape_without_a_flag():
    md = mistune.create_markdown(renderer=mistune.HTMLRenderer(escape=False))
    assert md("<b>hi</b>").strip() == "<p><b>hi</b></p>"


def test_custom_renderer_keeps_its_own_escape_with_plugins():
    class Custom(mistune.HTMLRenderer):
        pass

    md = mistune.create_markdown(renderer=Custom(escape=False), plugins=["strikethrough"])
    assert md("<i>x</i> ~~y~~").strip() == "<p><i>x</i> <del>y</del></p>"
