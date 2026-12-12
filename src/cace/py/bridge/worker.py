import ast
import json
import sys


class WorkerError(Exception):
    def __init__(self, code, message, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra

    def to_dict(self):
        return {"code": self.code, "message": self.message, **self.extra}


def _capabilities(params):
    result = {
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "jedi": None,
        "rope": None,
        "engine": "venv-ast",
    }
    try:
        import jedi

        result["jedi"] = getattr(jedi, "__version__", None)
    except ImportError:
        pass
    try:
        import rope

        result["rope"] = getattr(rope, "VERSION", None)
    except ImportError:
        pass
    return result


def _walk_symbols(node, prefix, symbols):
    for child in ast.iter_child_nodes(node):
        if isinstance(child, ast.ClassDef):
            qual = prefix + child.name
            symbols.append({
                "name": child.name,
                "qualname": qual,
                "kind": "class",
                "line": child.lineno,
                "col": child.col_offset,
                "endLine": child.end_lineno,
                "endCol": child.end_col_offset,
            })
            _walk_symbols(child, qual + ".", symbols)
        elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            qual = prefix + child.name
            kind = "async_function" if isinstance(child, ast.AsyncFunctionDef) else "function"
            symbols.append({
                "name": child.name,
                "qualname": qual,
                "kind": kind,
                "line": child.lineno,
                "col": child.col_offset,
                "endLine": child.end_lineno,
                "endCol": child.end_col_offset,
            })
            _walk_symbols(child, qual + ".", symbols)
        else:
            _walk_symbols(child, prefix, symbols)


def _parse(params):
    path = params["path"]
    try:
        with open(path, "r", encoding="utf-8") as f:
            source = f.read()
    except OSError as e:
        raise WorkerError("FILE_NOT_FOUND", str(e))
    try:
        tree = ast.parse(source, filename=path)
    except SyntaxError as e:
        raise WorkerError("PARSE_ERROR", e.msg, line=e.lineno, offset=e.offset)

    symbols = []
    _walk_symbols(tree, "", symbols)

    imports = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append({
                    "module": alias.name,
                    "names": [alias.asname or alias.name],
                    "line": node.lineno,
                    "level": 0,
                    "relative": False,
                })
        elif isinstance(node, ast.ImportFrom):
            imports.append({
                "module": node.module or "",
                "names": [a.asname or a.name for a in node.names],
                "line": node.lineno,
                "level": node.level,
                "relative": node.level > 0,
            })

    return {"symbols": symbols, "imports": imports, "engine": "venv-ast"}


METHODS = {
    "capabilities": _capabilities,
    "parse": _parse,
}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            _send({"id": None, "ok": False, "error": {"code": "INVALID_PARAMS", "message": f"bad JSON: {e}"}})
            continue
        req_id = req.get("id")
        if req_id is None:
            continue
        method = req.get("method")
        handler = METHODS.get(method)
        if handler is None:
            _send({"id": req_id, "ok": False, "error": {"code": "INVALID_PARAMS", "message": f"unknown method: {method}"}})
            continue
        try:
            result = handler(req.get("params") or {})
        except WorkerError as e:
            _send({"id": req_id, "ok": False, "error": e.to_dict()})
        except KeyError as e:
            _send({"id": req_id, "ok": False, "error": {"code": "INVALID_PARAMS", "message": f"missing param: {e}"}})
        except Exception as e:
            _send({"id": req_id, "ok": False, "error": {"code": "INTERNAL", "message": str(e)}})
        else:
            _send({"id": req_id, "ok": True, "result": result})


def _send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
