# Copyright (c) Jupyter Development Team.
# Distributed under the terms of the Modified BSD License.

"""
Tests for the custom.css addon.
"""

import json
import re

LINK_RE = r'<link class="jupyterlite-custom-css" rel="stylesheet" href="([^"?]+)\?_=[0-9a-f]{8}">'


def write_css(folder, css):
    """
    Write a custom/custom.css in the lite dir or in an app folder.
    """
    custom_css = folder / "custom" / "custom.css"
    custom_css.parent.mkdir(parents=True, exist_ok=True)
    custom_css.write_text(css)


def build(lite_dir, script_runner):
    """
    Run a build in the lite dir.
    """
    result = script_runner.run(["jupyter", "lite", "build"], cwd=str(lite_dir))
    assert result.success


def links(lite_dir, app):
    """
    The custom.css hrefs linked in the index.html of an app.
    """
    html = (lite_dir / "_output" / app / "index.html").read_text()
    return re.findall(LINK_RE, html)


def test_root_custom_css(an_empty_lite_dir, script_runner):
    """
    The root custom.css is copied, and linked in every app.
    """
    write_css(an_empty_lite_dir, "body { color: red; }")
    build(an_empty_lite_dir, script_runner)

    output = an_empty_lite_dir / "_output"
    assert (output / "custom" / "custom.css").read_text() == "body { color: red; }"
    for app in ["lab", "repl", "tree", "edit", "notebooks", "consoles"]:
        assert links(an_empty_lite_dir, app) == ["../custom/custom.css"]
    assert "jupyterlite-custom-css" not in (output / "index.html").read_text()


def test_app_custom_css(an_empty_lite_dir, script_runner):
    """
    An app custom.css is linked after the root one, in that app only.
    """
    write_css(an_empty_lite_dir, "body { color: red; }")
    write_css(an_empty_lite_dir / "repl", "body { color: blue; }")
    build(an_empty_lite_dir, script_runner)

    output = an_empty_lite_dir / "_output"
    assert (output / "repl" / "custom" / "custom.css").read_text() == "body { color: blue; }"
    assert links(an_empty_lite_dir, "repl") == ["../custom/custom.css", "custom/custom.css"]
    assert links(an_empty_lite_dir, "lab") == ["../custom/custom.css"]


def test_app_custom_css_only(an_empty_lite_dir, script_runner):
    """
    An app custom.css without a root one, with explicit apps.
    """
    write_css(an_empty_lite_dir / "repl", "body { color: blue; }")
    config = {"LiteBuildConfig": {"apps": ["lab", "repl"]}}
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))
    build(an_empty_lite_dir, script_runner)

    assert not (an_empty_lite_dir / "_output" / "custom").exists()
    assert links(an_empty_lite_dir, "repl") == ["custom/custom.css"]
    assert links(an_empty_lite_dir, "lab") == []


def test_custom_css_assets(an_empty_lite_dir, script_runner):
    """
    The other files of a custom folder are copied, and removed with their source.
    """
    write_css(an_empty_lite_dir, "body { background: url('images/logo.svg'); }")
    logo = an_empty_lite_dir / "custom" / "images" / "logo.svg"
    logo.parent.mkdir()
    logo.write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
    build(an_empty_lite_dir, script_runner)

    output_logo = an_empty_lite_dir / "_output" / "custom" / "images" / "logo.svg"
    assert output_logo.read_text() == logo.read_text()

    logo.unlink()
    build(an_empty_lite_dir, script_runner)
    assert not output_logo.exists()


def test_custom_folder_without_custom_css(an_empty_lite_dir, script_runner):
    """
    A custom folder without a custom.css is not published.
    """
    (an_empty_lite_dir / "custom").mkdir()
    (an_empty_lite_dir / "custom" / "notes.txt").write_text("not for the site")
    build(an_empty_lite_dir, script_runner)

    assert not (an_empty_lite_dir / "_output" / "custom").exists()
    assert links(an_empty_lite_dir, "lab") == []


def test_rebuild_custom_css(an_empty_lite_dir, script_runner):
    """
    A rebuild after a change updates the link, and does not add another one.
    """
    lab_index = an_empty_lite_dir / "_output" / "lab" / "index.html"

    write_css(an_empty_lite_dir, "body { color: red; }")
    build(an_empty_lite_dir, script_runner)
    before = lab_index.read_text()

    write_css(an_empty_lite_dir, "body { color: blue; }")
    build(an_empty_lite_dir, script_runner)
    after = lab_index.read_text()

    assert links(an_empty_lite_dir, "lab") == ["../custom/custom.css"]
    assert before != after
    assert re.sub(LINK_RE, "", before) == re.sub(LINK_RE, "", after)


def test_no_custom_css(an_empty_lite_dir, script_runner):
    """
    Without a custom.css, nothing is linked.
    """
    build(an_empty_lite_dir, script_runner)

    assert not (an_empty_lite_dir / "_output" / "custom").exists()
    assert links(an_empty_lite_dir, "lab") == []


def test_custom_css_status(an_empty_lite_dir, script_runner):
    """
    The status reports the number of custom.css files.
    """
    write_css(an_empty_lite_dir, "body { color: red; }")
    write_css(an_empty_lite_dir / "lab", "body { color: blue; }")

    result = script_runner.run(["jupyter", "lite", "status"], cwd=str(an_empty_lite_dir))
    assert result.success
    assert "custom/custom.css: 2" in result.stdout


def test_custom_css_without_app_archive(an_empty_lite_dir, script_runner):
    """
    Without the static addon and an app archive, the apps come from the site.
    """
    build(an_empty_lite_dir, script_runner)
    write_css(an_empty_lite_dir, "body { color: red; }")
    config = {"LiteBuildConfig": {"app_archive": None}}
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))
    result = script_runner.run(
        ["jupyter", "lite", "build", "--disable-addons", "static"], cwd=str(an_empty_lite_dir)
    )

    assert result.success
    assert links(an_empty_lite_dir, "lab") == ["../custom/custom.css"]
