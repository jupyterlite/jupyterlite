# Use additional Python packages

`jupyterlite-pyodide-kernel` uses several techniques for loading Python packages at
runtime:

- Pyodide's [loadPackagesFromImports] functionality for packages in a Pyodide
  distribution
  - this may be modified by
    [`jupyterlite-pyodide-kernel[lock]`](patch-a-distribution-with-jupyterlite-pyodide-kernel-lock).
- `piplite`'s API (or `%pip` magic) layer on top of [micropip]

[loadPackagesFromImports]:
  https://pyodide.org/en/stable/usage/api/js-api.html#pyodide.loadPackagesFromImports
[micropip]: https://pyodide.org/en/latest/usage/loading-packages.html?#micropip

## Run time

### Installing packages at runtime

Site users can download and install packages at runtime.

For example, to install `snowballstemmer` from PyPI:

```py
%pip install -q snowballstemmer
```

... which translates to:

```py
import piplite

await piplite.install("snowballstemmer")
```

### How a package install is resolved

JupyterLite does not use a custom Pyodide build unless you configure one. By default it
uses the standard Pyodide distribution bundled with `jupyterlite-pyodide-kernel`, and
then adds its own sources of packages on top of it. When you run `import` or
`%pip install`, packages are looked up in roughly this order:

1. Packages already in the Pyodide distribution, loaded by Pyodide's
   `loadPackagesFromImports`. These are the packages listed in
   [Pyodide's list of packages](https://pyodide.org/en/stable/usage/packages-in-pyodide.html).
2. Wheels added to the site at build time, such as those configured with
   [`piplite_urls`](./wheels.md) or patched into the distribution with
   `jupyterlite-pyodide-kernel[lock]`.
3. Pure Python wheels or Pyodide-compatible wheels fetched at runtime by `micropip`
   from the package index (PyPI by default).

So a package such as `duckdb` can install with `%pip install duckdb` even though it is
not in the Pyodide distribution: it is fetched by `micropip` at runtime, and it only
works if a compatible wheel exists for the Pyodide version in use. A plain Pyodide
console may not have access to the same wheels or index configuration, which is why
the same command can succeed in JupyterLite and fail there.

```{note}
Some Python packages, such as Jupyter widgets or MIME renderers, may require a
frontend extension to also be installed.

If a widget displays as text such as `IntSlider(value=0)`, check that `ipywidgets`
is installed in the environment where you run `jupyter lite build`. It installs
`jupyterlab_widgets`, which provides the frontend widget manager. Rebuild the site
after adding `ipywidgets` to your build requirements, and make sure `ipywidgets` is
also installed in the Pyodide kernel.

See [simple extensions](../../howto/configure/simple_extensions.md) for more information.

See also how to [ship additional wheels](./wheels.md) at build time.
```

## Build time

### Bundling additional packages by default

(patch-a-distribution-with-jupyterlite-pyodide-kernel-lock)=

#### Patch a distribution with `jupyterlite-pyodide-kernel[lock]`

Many wheels can be patched into a Pyodide distribution at build time with the optional
[`jupyterlite-pyodide-kernel[lock]`][adding-wheels-with-jupyterlite-pyodide-kernel-lock].

#### Build a new distribution with `pyodide-build`

The most general way to make additional packages available to `import` when starting the
`jupyterlite-pyodide-kernel` is to add new packages to a site's Pyodide distribution.

The process is detailed in the [Pyodide documentation][pyodide-packages].

Once you have added new packages and their dependencies and rebuilt Pyodide, you can
[configure JupyterLite to use a custom Pyodide distribution](./pyodide.md).

[pyodide-packages]: https://pyodide.org/en/stable/development/building-packages.html
