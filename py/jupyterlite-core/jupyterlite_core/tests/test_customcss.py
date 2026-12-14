# Copyright (c) Jupyter Development Team.
# Distributed under the terms of the Modified BSD License.

"""
Tests for the custom.css addon.
"""

import json
import re

LINK_RE = r'<link class="jupyterlite-custom-css" rel="stylesheet" href="([^"?]+)\?_=[0-9a-f]{8}">'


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
    (an_empty_lite_dir / "custom.css").write_text("body { color: red; }")
    build(an_empty_lite_dir, script_runner)

    output = an_empty_lite_dir / "_output"
    assert (output / "custom.css").read_text() == "body { color: red; }"
    for app in ["lab", "repl", "tree", "edit", "notebooks", "consoles"]:
        assert links(an_empty_lite_dir, app) == ["../custom.css"]
    assert "jupyterlite-custom-css" not in (output / "index.html").read_text()


def test_app_custom_css(an_empty_lite_dir, script_runner):
    """
    An app custom.css is linked after the root one, in that app only.
    """
    (an_empty_lite_dir / "custom.css").write_text("body { color: red; }")
    (an_empty_lite_dir / "repl").mkdir()
    (an_empty_lite_dir / "repl" / "custom.css").write_text("body { color: blue; }")
    build(an_empty_lite_dir, script_runner)

    output = an_empty_lite_dir / "_output"
    assert (output / "repl" / "custom.css").read_text() == "body { color: blue; }"
    assert links(an_empty_lite_dir, "repl") == ["../custom.css", "custom.css"]
    assert links(an_empty_lite_dir, "lab") == ["../custom.css"]


def test_app_custom_css_only(an_empty_lite_dir, script_runner):
    """
    An app custom.css without a root one, with explicit apps.
    """
    (an_empty_lite_dir / "repl").mkdir()
    (an_empty_lite_dir / "repl" / "custom.css").write_text("body { color: blue; }")
    config = {"LiteBuildConfig": {"apps": ["lab", "repl"]}}
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))
    build(an_empty_lite_dir, script_runner)

    assert not (an_empty_lite_dir / "_output" / "custom.css").exists()
    assert links(an_empty_lite_dir, "repl") == ["custom.css"]
    assert links(an_empty_lite_dir, "lab") == []


def test_rebuild_custom_css(an_empty_lite_dir, script_runner):
    """
    A rebuild after a change updates the link, and does not add another one.
    """
    custom_css = an_empty_lite_dir / "custom.css"
    lab_index = an_empty_lite_dir / "_output" / "lab" / "index.html"

    custom_css.write_text("body { color: red; }")
    build(an_empty_lite_dir, script_runner)
    before = lab_index.read_text()

    custom_css.write_text("body { color: blue; }")
    build(an_empty_lite_dir, script_runner)
    after = lab_index.read_text()

    assert links(an_empty_lite_dir, "lab") == ["../custom.css"]
    assert before != after
    assert re.sub(LINK_RE, "", before) == re.sub(LINK_RE, "", after)


def test_no_custom_css(an_empty_lite_dir, script_runner):
    """
    Without a custom.css, nothing is linked.
    """
    build(an_empty_lite_dir, script_runner)

    assert not (an_empty_lite_dir / "_output" / "custom.css").exists()
    assert links(an_empty_lite_dir, "lab") == []


def test_custom_css_status(an_empty_lite_dir, script_runner):
    """
    The status reports the number of custom.css files.
    """
    (an_empty_lite_dir / "custom.css").write_text("body { color: red; }")
    (an_empty_lite_dir / "lab").mkdir()
    (an_empty_lite_dir / "lab" / "custom.css").write_text("body { color: blue; }")

    result = script_runner.run(["jupyter", "lite", "status"], cwd=str(an_empty_lite_dir))
    assert result.success
    assert "custom.css: 2" in result.stdout


def test_custom_css_without_app_archive(an_empty_lite_dir, script_runner):
    """
    Without the static addon and an app archive, the apps come from the site.
    """
    build(an_empty_lite_dir, script_runner)
    (an_empty_lite_dir / "custom.css").write_text("body { color: red; }")
    config = {"LiteBuildConfig": {"app_archive": None}}
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))
    result = script_runner.run(
        ["jupyter", "lite", "build", "--disable-addons", "static"], cwd=str(an_empty_lite_dir)
    )

    assert result.success
    assert links(an_empty_lite_dir, "lab") == ["../custom.css"]
