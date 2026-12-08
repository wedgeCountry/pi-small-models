export interface ParsedSymbol {
  name: string;
  qualname: string;
  kind: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface ParsedImport {
  module: string;
  names: string[];
  line: number;
  level: number;
  relative: boolean;
}

export interface ParseOutput {
  symbols: ParsedSymbol[];
  imports: ParsedImport[];
  engine: string;
}

export interface PythonParser {
  parse(filePath: string): Promise<ParseOutput>;
}
