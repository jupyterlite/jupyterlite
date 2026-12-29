# Adding Custom CSS

Like JupyterLab and Jupyter Notebook, JupyterLite can load a `custom.css` file to change
the look of the site.

```{note}
Use a custom CSS file to make small changes to the default styling. To customize the
appearance of JupyterLite, use a [JupyterLab theme](#jupyterlab-themes).
```

## JupyterLab themes

JupyterLite supports the same themes as JupyterLab. They are distributed as extensions:

- to use an existing theme, [add its extension to your site](./simple_extensions.md),
  then [set it as the default theme](./config_files.md#overridesjson)
- to create your own theme, follow the JupyterLab documentation on [theme
  plugins][theme-plugins]. The [extension template][extension-template] has a `theme`
  option to get started

A theme can be shared between sites, and users can switch to another one. The rules of a
`custom.css` file apply on top of all the themes, light and dark. They can also depend
on the internal structure of the page, which can change in a new version of JupyterLite.

Use a `custom.css` file when a theme is too much for what you need, for example to
adjust a color or to hide an element.

[theme-plugins]:
  https://jupyterlab.readthedocs.io/en/stable/extension/extension_dev.html#theme-plugins
[extension-template]: https://github.com/jupyterlab/extension-template

## Add a custom CSS file

Create a `custom` folder in your lite directory, with a `custom.css` file:

```
{lite-dir}/custom/custom.css
```

When you run `jupyter lite build`, the folder is copied to `{output-dir}/custom`, and
its `custom.css` is linked in the `index.html` page of each app. The link includes a
hash of the file, so browsers load the new version after a rebuild.

This is the same layout as in JupyterLab. If you already have a `~/.jupyter/custom`
folder, you can copy it to your lite directory.

## Add images, fonts and other files

All the files of the `custom` folder are copied to the site. Use relative URLs to refer
to them in `custom.css`:

```
{lite-dir}/
└── custom/
    ├── custom.css
    └── images/
        └── background.svg
```

```css
body .jp-Launcher {
  background-image: url('images/background.svg');
}
```

## Custom CSS for a specific app

To style a single app, add a `custom` folder to the folder of that app:

```
{lite-dir}/
├── custom/
│   └── custom.css       # all the apps
├── lab/
│   └── custom/
│       └── custom.css   # JupyterLab only
└── repl/
    └── custom/
        └── custom.css   # the REPL only
```

The `custom.css` of an app loads after the root `custom.css`, so its rules take
precedence. The apps are `lab`, `notebooks`, `tree`, `edit`, `consoles` and `repl`.

## Writing rules that apply

As in JupyterLab, `custom.css` loads before the styles of the application. If a rule has
the same specificity as a rule of JupyterLab, the rule of JupyterLab wins. To make sure
your rules apply:

- set the theme CSS variables on `:root:root`, which is more specific than the `:root`
  of the themes
- start the other selectors with `body`, or use `!important`

The rules apply to both the light and dark themes. A light background, for example,
makes the light text of a dark theme hard to read. To limit the rules to one type of
theme, use the `data-jp-theme-light` attribute of the `body`:

- `:root:has(body[data-jp-theme-light='true'])` for the CSS variables of the light
  themes
- `body[data-jp-theme-light='true']` at the start of the other selectors

For the dark themes, use `'false'`. Set the CSS variables on `:root` and not on `body`,
because the themes define some variables from other variables on `:root`.

## Examples

### Adjust a few colors

```css
:root:has(body[data-jp-theme-light='true']) {
  --jp-brand-color1: #7c3aed;
  --jp-layout-color0: #faf5ff;
  --jp-cell-editor-background: #f3e8ff;
}

:root:has(body[data-jp-theme-light='false']) {
  --jp-brand-color1: #a78bfa;
  --jp-layout-color0: #1e1b2e;
  --jp-cell-editor-background: #2a2540;
}
```

### Change the color of the top bar

```css
body #jp-top-panel {
  background: linear-gradient(90deg, #7c3aed, #db2777);
}

body #jp-top-panel .lm-Widget {
  background: transparent;
  color: white;
}
```

The second rule removes the background of the menu bar and of the other widgets in the
top bar, so that the gradient shows.

### Use other colors in the REPL

In `{lite-dir}/repl/custom/custom.css`:

```css
:root:has(body[data-jp-theme-light='true']) {
  --jp-layout-color0: #ecfdf5;
  --jp-cell-editor-background: #d1fae5;
}

:root:has(body[data-jp-theme-light='false']) {
  --jp-layout-color0: #022c22;
  --jp-cell-editor-background: #064e3b;
}
```

The REPL loads the root `custom.css` first, then these rules.

## Checking the status

To show the number of `custom.css` files in your lite directory, run:

```bash
jupyter lite status
```

In JupyterLab and on the Jupyter Notebook file browser page, the
[JupyterLite Site Drive](../../reference/contents.md#inspecting-the-site-configuration)
shows the root `custom/custom.css` and the one of that page, such as
`lab/custom/custom.css` or `tree/custom/custom.css`. It does not show the `custom.css`
of the other apps, such as `repl/custom/custom.css`, or the other files of the `custom`
folders.
