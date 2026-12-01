import pytest

import click
from click.testing import CliRunner


def _nine(recwarn):
    return [w for w in recwarn if "9.0" in str(w.message)]


@pytest.mark.parametrize(
    "make",
    [
        pytest.param(lambda: click.Argument(["0foo"]), id="argument-leading-digit"),
        pytest.param(lambda: click.Argument(["foo.bar"]), id="argument-dot"),
        pytest.param(lambda: click.Argument(["foo bar"]), id="argument-space"),
    ],
)
def test_non_identifier_name_warns(recwarn, make):
    make()
    assert _nine(recwarn)


@pytest.mark.parametrize("decl", ["Foo_Bar", "X_Y"])
def test_unnormalized_explicit_name_warns_and_keeps_name(recwarn, decl):
    param = click.Option(["--x", decl])
    assert _nine(recwarn)
    assert param.name == decl


@pytest.mark.parametrize(
    "make",
    [
        pytest.param(lambda: click.Argument(["foo-bar"]), id="argument-hyphen"),
        pytest.param(lambda: click.Argument(["Foo_Bar"]), id="argument-case"),
        pytest.param(lambda: click.Option(["--foo-bar"]), id="option-hyphen"),
        pytest.param(lambda: click.Option(["--Foo-Bar"]), id="derived-not-explicit"),
        pytest.param(lambda: click.Option(["--0foo", "zero_foo"]), id="option-explicit-name"),
        pytest.param(lambda: click.Option(["--x", "foo_bar"]), id="already-lower"),
        pytest.param(lambda: click.Option(["--match"]), id="soft-keyword-match"),
        pytest.param(lambda: click.Argument(["type"]), id="soft-keyword-type"),
        pytest.param(lambda: click.Option(["--True"]), id="true"),
        pytest.param(lambda: click.Option(["--None"]), id="none"),
    ],
)
def test_usable_name_is_silent(recwarn, make):
    make()
    assert _nine(recwarn) == []


def test_command_with_unnormalized_name_still_runs(recwarn):
    @click.command()
    @click.option("--x", "Foo_Bar")
    def cli(Foo_Bar):
        click.echo(Foo_Bar)

    result = CliRunner().invoke(cli, ["--x", "hello"])
    assert result.exit_code == 0, result.output
    assert result.output == "hello\n"
