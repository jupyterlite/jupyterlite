# Copyright (c) Jupyter Development Team.
# Distributed under the terms of the Modified BSD License.

"""
A JupyterLite addon to load a custom.css, like JupyterLab and Jupyter Notebook.

A ``custom/custom.css`` in the ``lite_dir`` applies to all apps. One in an app folder,
such as ``lab/custom/custom.css``, applies to that app only, and loads after the root
one, so its rules take precedence.
"""

import json
import re
import tarfile
from functools import cached_property
from hashlib import sha256
from pathlib import Path

from ..constants import CUSTOM_CSS, INDEX_HTML, UTF8
from .base import BaseAddon

LINK_CLASS = "jupyterlite-custom-css"
LINK_RE = re.compile(rf'\s*<link [^>]*class="{LINK_CLASS}"[^>]*>')


class CustomCSSAddon(BaseAddon):
    """
    Copy the custom folders to the output, and link their custom.css in the app pages.
    """

    __all__ = ["status", "build", "post_build"]

    def status(self, manager):
        """
        Report the number of custom.css files.
        """
        count = sum((manager.lite_dir / path).exists() for path in self.paths)
        yield self.task(
            name=CUSTOM_CSS,
            actions=[lambda: print(f"""    {CUSTOM_CSS}: {count}""")],
        )

    def build(self, manager):
        """
        Copy each folder with a custom.css, as it can link to images, fonts or other CSS.
        """
        for path in self.paths:
            if not (manager.lite_dir / path).exists():
                continue
            folder = path.parent
            src, dest = manager.lite_dir / folder, manager.output_dir / folder
            file_dep = [
                p for p in src.rglob("*") if not (p.is_dir() or self.is_ignored_sourcemap(p.name))
            ]
            yield self.task(
                name=f"copy:{folder.as_posix()}",
                file_dep=file_dep,
                targets=[dest / p.relative_to(src) for p in file_dep],
                actions=[(self.copy_one, [src, dest])],
            )

    def post_build(self, manager):
        """
        Link the custom.css files in the index.html of each app.
        """
        for app in self.apps:
            index_html = manager.output_dir / app / INDEX_HTML
            candidates = {
                manager.output_dir / CUSTOM_CSS: f"../{CUSTOM_CSS}",
                manager.output_dir / app / CUSTOM_CSS: CUSTOM_CSS,
            }
            hrefs = {css: href for css, href in candidates.items() if css.exists()}
            if not hrefs or not index_html.exists():
                continue
            yield self.task(
                name=f"link:{app}",
                file_dep=[index_html, *hrefs],
                actions=[(self.link_one, [index_html, hrefs])],
            )

    @cached_property
    def apps(self):
        """
        The configured apps, or all the apps of the app archive or of the site.
        """
        if self.manager.apps:
            return list(self.manager.apps)
        archive = self.manager.app_archive
        site_package_json = self.manager.output_dir / "package.json"
        if archive and archive.exists():
            with tarfile.open(archive, "r:gz") as tar:
                package_json = json.load(tar.extractfile("package/package.json"))
        elif site_package_json.exists():
            # without the static addon, the app files can already be in the site
            package_json = json.loads(site_package_json.read_text(**UTF8))
        else:
            return []
        return package_json["jupyterlite"]["apps"]

    @property
    def paths(self):
        """
        The root custom.css, then the custom.css of each app, as relative paths.
        """
        return [Path(CUSTOM_CSS), *[Path(app, CUSTOM_CSS) for app in self.apps]]

    def link_one(self, index_html, hrefs):
        """
        Replace the custom.css links in an index.html, with a hash to bust the cache.
        """
        html = LINK_RE.sub("", index_html.read_text(**UTF8))
        links = "".join(
            f'  <link class="{LINK_CLASS}" rel="stylesheet" '
            f'href="{href}?_={sha256(css.read_bytes()).hexdigest()[:8]}">\n  '
            for css, href in hrefs.items()
        )
        index_html.write_text(html.replace("</head>", f"{links}</head>", 1), **UTF8)
        self.maybe_timestamp(index_html)
