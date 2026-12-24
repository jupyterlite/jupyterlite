# Copyright (c) Jupyter Development Team.
# Distributed under the terms of the Modified BSD License.

"""tests of various mechanisms of providing federated_extensions"""

import json
import os
import shutil

from pytest import mark

from .conftest import CONDA_PKGS, FIXTURES, WHEELS

try:  # pragma: no cover
    __import__("libarchive")
    HAS_LIBARCHIVE = True
except Exception:  # pragma: no cover
    HAS_LIBARCHIVE = False


@mark.parametrize("remote", [True, False])
@mark.parametrize(
    "ext_name",
    [p.name for p in [*WHEELS, *CONDA_PKGS] if HAS_LIBARCHIVE or not p.name.endswith(".conda")],
)
@mark.parametrize("use_libarchive", [True, False] if HAS_LIBARCHIVE else [False])
def test_federated_extensions(  # noqa: PLR0913, PLR0917
    an_empty_lite_dir, script_runner, remote, ext_name, use_libarchive, a_fixture_server
):
    """can we include a single extension from an archive"""
    if remote:
        federated_extensions = [f"{a_fixture_server}/{ext_name}"]
    else:
        shutil.copy2(FIXTURES / ext_name, an_empty_lite_dir / ext_name)
        federated_extensions = [ext_name]

    config = {
        "LiteBuildConfig": {
            "federated_extensions": federated_extensions,
            "ignore_sys_prefix": ["federated_extensions"],
            "settings_overrides": ["overrides.json"],
            "apps": ["lab"],
        },
    }
    overrides = {"the-smallest-extension:plugin": {}}

    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))
    (an_empty_lite_dir / "overrides.json").write_text(json.dumps(overrides))

    extra_args = [] if use_libarchive else ["--no-libarchive"]

    build = script_runner.run(["jupyter", "lite", "build", *extra_args], cwd=str(an_empty_lite_dir))

    if ext_name.endswith(".conda") and not use_libarchive:
        assert not build.success
        return

    assert build.success

    check = script_runner.run(["jupyter", "lite", "check", *extra_args], cwd=str(an_empty_lite_dir))
    assert check.success

    output = an_empty_lite_dir / "_output"
    lite_json = output / "jupyter-lite.json"
    lite_data = json.loads(lite_json.read_text(encoding="utf-8"))
    smallest_dir = output / "extensions/the-smallest-extension"
    assert smallest_dir.exists()
    lite_ext = lite_data["jupyter-config-data"]["federated_extensions"]
    smallest = lite_ext[0]
    assert (smallest_dir / smallest["load"]).exists()
    assert "extension" in smallest
    assert "mimeExtension" in smallest
    assert "style" in smallest
    assert "disabledExtensions" not in smallest

    lab_build = output / "build"
    assert (lab_build / "themes/the-smallest-extension/index.css").exists()


def test_federated_extension_disabled_extensions(an_empty_lite_dir, script_runner):
    """does an extension keep the disabledExtensions of its package.json"""
    disabled = ["@jupyterlab/application-extension:logo", "some-extension"]
    package = {
        "name": "my-extension",
        "version": "0.1.0",
        "jupyterlab": {
            "_build": {"load": "static/remoteEntry.js", "extension": "./extension"},
            "disabledExtensions": disabled,
        },
    }
    extension_dir = an_empty_lite_dir / "my-extension"
    (extension_dir / "static").mkdir(parents=True)
    (extension_dir / "static/remoteEntry.js").write_text("", encoding="utf-8")
    (extension_dir / "package.json").write_text(json.dumps(package), encoding="utf-8")

    config = {
        "LiteBuildConfig": {
            "federated_extensions": ["my-extension"],
            "ignore_sys_prefix": ["federated_extensions"],
            "apps": ["lab"],
        },
    }
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))

    build = script_runner.run(["jupyter", "lite", "build"], cwd=str(an_empty_lite_dir))
    assert build.success

    check = script_runner.run(["jupyter", "lite", "check"], cwd=str(an_empty_lite_dir))
    assert check.success

    lite_json = an_empty_lite_dir / "_output/jupyter-lite.json"
    config_data = json.loads(lite_json.read_text(encoding="utf-8"))["jupyter-config-data"]
    [extension] = config_data["federated_extensions"]
    assert extension["name"] == "my-extension"
    assert extension["disabledExtensions"] == disabled
    # the entries apply on page load, only if the site does not disable the extension
    assert not set(disabled) & set(config_data.get("disabledExtensions", []))


def write_extensions(root, paths):
    """
    write minimal prebuilt extensions, in a labextensions folder for each path
    """
    for path, names in paths.items():
        for name in names:
            package = {
                "name": name,
                "version": "0.1.0",
                "jupyterlab": {"_build": {"load": f"static/{path}.js"}},
            }
            extension_dir = root / path / "labextensions" / name
            extension_dir.mkdir(parents=True)
            (extension_dir / "package.json").write_text(json.dumps(package), encoding="utf-8")


def read_loads(lite_dir):
    """
    get the load entry of each extension of the built site
    """
    lite_json = lite_dir / "_output/jupyter-lite.json"
    config_data = json.loads(lite_json.read_text(encoding="utf-8"))["jupyter-config-data"]
    return {ext["name"]: ext["load"] for ext in config_data["federated_extensions"]}


def test_federated_extensions_jupyter_path(an_empty_lite_dir, script_runner, tmp_path):
    """are extensions found in the Jupyter paths, with the first path taking precedence"""
    paths = {
        "local": ["@org/a"],
        "extra": ["@org/a", "b"],
        "path": ["@org/a", "b", "c"],
        "data": ["@org/a", "b", "c", "d"],
    }
    write_extensions(tmp_path, paths)

    config = {
        "LiteBuildConfig": {"federated_extensions": [str(tmp_path / "local/labextensions/@org/a")]}
    }
    (an_empty_lite_dir / "jupyter_lite_config.json").write_text(json.dumps(config))

    extra = tmp_path / "extra/labextensions"
    build = script_runner.run(
        ["jupyter", "lite", "build", f"--FederatedExtensionAddon.extra_labextensions_path={extra}"],
        cwd=str(an_empty_lite_dir),
        env={
            **os.environ,
            "JUPYTER_PATH": str(tmp_path / "path"),
            "JUPYTER_DATA_DIR": str(tmp_path / "data"),
        },
    )
    assert build.success

    loads = read_loads(an_empty_lite_dir)
    assert loads["@org/a"] == "static/local.js"
    assert loads["b"] == "static/extra.js"
    assert loads["c"] == "static/path.js"
    assert loads["d"] == "static/data.js"


@mark.parametrize(
    "args",
    [
        ["--FederatedExtensionAddon.labextensions_path={custom}"],
        ["--FederatedExtensionAddon.extra_labextensions_path={custom}", "--ignore-sys-prefix"],
    ],
)
def test_federated_extensions_no_jupyter_path(an_empty_lite_dir, script_runner, tmp_path, args):
    """
    are the Jupyter paths skipped when the paths are set, or sys.prefix is ignored
    """
    write_extensions(tmp_path, {"custom": ["a"], "path": ["a", "b"]})

    custom = tmp_path / "custom/labextensions"
    build = script_runner.run(
        ["jupyter", "lite", "build", *[arg.format(custom=custom) for arg in args]],
        cwd=str(an_empty_lite_dir),
        env={**os.environ, "JUPYTER_PATH": str(tmp_path / "path")},
    )
    assert build.success

    assert read_loads(an_empty_lite_dir) == {"a": "static/custom.js"}
