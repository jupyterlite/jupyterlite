// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

// Check direct imports in package source directories against their manifests.
const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const ts = require('typescript');

/** Return the npm package name for a bare module specifier. */
function packageName(specifier) {
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#') ||
    specifier.includes(':') ||
    isBuiltin(specifier)
  ) {
    return undefined;
  }
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    return parts.length > 1 ? parts.slice(0, 2).join('/') : undefined;
  }
  return parts[0] || undefined;
}

/** Identify explicit type-only imports (including inline type specifiers). */
function typeOnlyImport(clause) {
  if (!clause) {
    return false;
  }
  if (clause.isTypeOnly) {
    return true;
  }
  const bindings = clause.namedBindings;
  return Boolean(
    !clause.name &&
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length &&
      bindings.elements.every((element) => element.isTypeOnly),
  );
}

/** Parse literal module references using the existing TypeScript compiler. */
function importedPackages(filename, contents) {
  const source = ts.createSourceFile(filename, contents, ts.ScriptTarget.Latest, true);
  const imports = [];
  function add(specifier, typeOnly) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) {
      return;
    }
    const name = packageName(specifier.text);
    if (name) {
      const { line } = source.getLineAndCharacterOfPosition(specifier.getStart(source));
      imports.push({
        name,
        line: line + 1,
        typeOnly: typeOnly || source.isDeclarationFile,
      });
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      add(node.moduleSpecifier, typeOnlyImport(node.importClause));
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      add(node.moduleSpecifier, Boolean(typeOnly));
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        add(node.moduleReference.expression, node.isTypeOnly);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, true);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      add(node.arguments[0], false);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

/** Iterate only TypeScript sources belonging to the workspace package. */
function* sourceFiles(directory) {
  if (!fs.existsSync(directory)) {
    return;
  }
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* sourceFiles(filename);
    } else if (entry.isFile() && /\.(?:[cm]?ts|tsx)$/.test(entry.name)) {
      yield filename;
    }
  }
}

function checkDependencies(root) {
  const diagnostics = [];
  const packages = path.join(root, 'packages');
  for (const entry of fs.readdirSync(packages, { withFileTypes: true })) {
    const directory = path.join(packages, entry.name);
    const manifestPath = path.join(directory, 'package.json');
    if (!entry.isDirectory() || !fs.existsSync(manifestPath)) {
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const runtime = new Set([
      ...Object.keys(manifest.dependencies || {}),
      ...Object.keys(manifest.peerDependencies || {}),
      ...Object.keys(manifest.optionalDependencies || {}),
    ]);
    const development = new Set(Object.keys(manifest.devDependencies || {}));
    for (const filename of sourceFiles(path.join(directory, 'src'))) {
      for (const { name, line, typeOnly } of importedPackages(
        filename,
        fs.readFileSync(filename, 'utf8'),
      )) {
        if (name === manifest.name || runtime.has(name)) {
          continue;
        }
        if (typeOnly && development.has(name)) {
          continue;
        }
        const relative = path.relative(root, filename).split(path.sep).join('/');
        const reason = development.has(name)
          ? 'runtime import is declared only in devDependencies'
          : 'imported package is not declared in package.json';
        diagnostics.push(`${relative}:${line}: ${manifest.name}: ${name}: ${reason}`);
      }
    }
  }
  return diagnostics.sort();
}

if (require.main === module) {
  const diagnostics = checkDependencies(path.resolve(__dirname, '..'));
  if (diagnostics.length) {
    console.error(diagnostics.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('All direct package source imports are declared.');
  }
}

module.exports = { checkDependencies, importedPackages };
