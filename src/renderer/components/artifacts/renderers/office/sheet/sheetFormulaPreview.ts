import type { CellObject, WorkBook } from 'xlsx';

import { readFormulaCachePresence } from './sheetFormulaCache';

// 结构化子集：主线程传真 XLSX，Worker 传 { utils, SSF } 即可（2026-11-27）。
type XlsxModule = {
  utils: { decode_cell: (addr: string) => { r: number; c: number }; encode_cell: (cell: { r: number; c: number }) => string };
  SSF: { format: (fmt: string | number, value: number) => string };
};
type Scalar = number | string | boolean | null;
type Value = Scalar | Scalar[];

const FormulaFunction = { Sum: 'SUM', CountA: 'COUNTA', CountIf: 'COUNTIF' } as const;
const FormulaLimits = { Length: 8192, Depth: 64, Steps: 500_000, RangeCells: 100_000 } as const;

class UnavailableFormula extends Error {}

function scalar(value: Value): Scalar {
  if (Array.isArray(value)) throw new UnavailableFormula();
  return value;
}

function numeric(value: Value): number {
  const input = scalar(value);
  if (input === null) return 0;
  if (typeof input !== 'number' || !Number.isFinite(input)) throw new UnavailableFormula();
  return input;
}

class FormulaParser {
  private position = 0;
  private depth = 0;

  constructor(
    private readonly formula: string,
    private readonly resolve: (sheet: string | undefined, start: string, end?: string) => Value,
    private readonly step: () => void,
  ) {}

  parse(): Scalar {
    if (this.formula.length > FormulaLimits.Length) throw new UnavailableFormula();
    const result = scalar(this.expression());
    this.space();
    if (this.position !== this.formula.length) throw new UnavailableFormula();
    return result;
  }

  private space() {
    while (/\s/.test(this.formula[this.position] ?? '') && this.position < this.formula.length) this.position++;
  }

  private take(token: string): boolean {
    this.space();
    if (!this.formula.startsWith(token, this.position)) return false;
    this.position += token.length;
    return true;
  }

  private expression(): Value {
    let value = this.product();
    for (;;) {
      if (this.take('+')) value = numeric(value) + numeric(this.product());
      else if (this.take('-')) value = numeric(value) - numeric(this.product());
      else return typeof value === 'number' ? numeric(value) : value;
    }
  }

  private product(): Value {
    let value = this.unary();
    for (;;) {
      if (this.take('*')) value = numeric(value) * numeric(this.unary());
      else if (this.take('/')) {
        const divisor = numeric(this.unary());
        if (divisor === 0) throw new UnavailableFormula();
        value = numeric(value) / divisor;
      } else return value;
    }
  }

  private unary(): Value {
    this.step();
    if (++this.depth > FormulaLimits.Depth) throw new UnavailableFormula();
    try {
      if (this.take('+')) return numeric(this.unary());
      if (this.take('-')) return -numeric(this.unary());
      let value = this.primary();
      while (this.take('%')) value = numeric(value) / 100;
      return value;
    } finally {
      this.depth--;
    }
  }

  private primary(): Value {
    this.space();
    if (this.take('(')) {
      const value = this.expression();
      if (!this.take(')')) throw new UnavailableFormula();
      return value;
    }
    const rest = this.formula.slice(this.position);
    const text = rest.match(/^"((?:[^"]|"")*)"/);
    if (text) {
      this.position += text[0].length;
      return text[1].replace(/""/g, '"');
    }
    const functionName = rest.match(/^([A-Za-z_][\w.]*)\s*\(/);
    if (functionName) {
      const name = functionName[1].toUpperCase();
      if (!Object.values(FormulaFunction).some(supported => supported === name)) throw new UnavailableFormula();
      this.position += functionName[0].length;
      const args: Value[] = [];
      if (!this.take(')')) {
        do { args.push(this.expression()); } while (this.take(','));
        if (!this.take(')')) throw new UnavailableFormula();
      }
      return this.call(name, args);
    }
    const reference = rest.match(/^(?:(?:'((?:[^']|'')+)'|([^\s!'"(),+*/:=<>\[\]-]+))!)?(\$?[A-Za-z]{1,3}\$?[1-9]\d*)(?::(\$?[A-Za-z]{1,3}\$?[1-9]\d*))?/);
    if (reference) {
      this.position += reference[0].length;
      return this.resolve(reference[1]?.replace(/''/g, "'") ?? reference[2], reference[3], reference[4]);
    }
    const number = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
    if (number) {
      this.position += number[0].length;
      return Number(number[0]);
    }
    throw new UnavailableFormula();
  }

  private call(name: string, args: Value[]): number {
    if (name === FormulaFunction.CountIf) {
      if (args.length !== 2 || !Array.isArray(args[0])) throw new UnavailableFormula();
      const criteria = scalar(args[1]);
      if (criteria === null || typeof criteria === 'boolean'
        || (typeof criteria === 'string' && (!criteria || /[<>=*?~]/.test(criteria)))) throw new UnavailableFormula();
      return args[0].filter(value => {
        if (value === null || typeof value === 'boolean') return false;
        if (typeof criteria === 'number' || (criteria.trim() !== '' && Number.isFinite(Number(criteria)))) {
          return value !== '' && Number.isFinite(Number(value)) && Number(value) === Number(criteria);
        }
        return String(value).toUpperCase() === criteria.toUpperCase();
      }).length;
    }
    if (args.length === 0) throw new UnavailableFormula();
    if (name === FormulaFunction.CountA) return args.flat().filter(value => value !== null).length;
    return args.reduce<number>((total, value) => {
      if (Array.isArray(value)) return total + value.reduce<number>((sum, entry) => sum + (typeof entry === 'number' ? entry : 0), 0);
      return total + numeric(value);
    }, 0);
  }
}

export interface SheetCellDisplay {
  text: string;
  formula?: string;
  pending: boolean;
}

export async function createSheetFormulaPreview(workbook: WorkBook, data: ArrayBuffer, XLSX: XlsxModule, preloadedZip?: import('jszip')) {
  const cached = await readFormulaCachePresence(data, workbook, preloadedZip);
  const resolved = new Map<string, Scalar>();
  const unavailable = new Set<string>();
  const active = new Set<string>();
  const names = new Map(workbook.SheetNames.map(name => [name.toUpperCase(), name]));
  let steps = 0;
  const step = () => {
    if (++steps > FormulaLimits.Steps) throw new UnavailableFormula();
  };
  const hasCache = (sheet: string, address: string, cell: CellObject): boolean => (
    cached === null ? cell.v !== undefined && cell.v !== null : Boolean(cached.get(sheet)?.has(address))
  );
  const getValue = (sheetName: string, address: string): Scalar => {
    step();
    const key = JSON.stringify([sheetName, address]);
    if (resolved.has(key)) return resolved.get(key)!;
    if (active.has(key) || unavailable.has(key) || active.size >= FormulaLimits.Depth) throw new UnavailableFormula();
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) throw new UnavailableFormula();
    const cell = sheet[address] as CellObject | undefined;
    if (!cell) return null;
    if ((cell.f || cell.F) && !hasCache(sheetName, address, cell)) {
      if (!cell.f || cell.F) throw new UnavailableFormula();
      active.add(key);
      try {
        const value = new FormulaParser(cell.f.replace(/^=/, ''), (targetSheet, start, end) => {
          const target = names.get((targetSheet ?? sheetName).toUpperCase());
          if (!target) throw new UnavailableFormula();
          const from = XLSX.utils.decode_cell(start.replace(/\$/g, '').toUpperCase());
          const to = end ? XLSX.utils.decode_cell(end.replace(/\$/g, '').toUpperCase()) : from;
          if (from.r < 0 || from.c < 0 || to.r < from.r || to.c < from.c || to.r >= 1048576 || to.c >= 16384
            || (to.r - from.r + 1) * (to.c - from.c + 1) > FormulaLimits.RangeCells) throw new UnavailableFormula();
          if (!end) return getValue(target, XLSX.utils.encode_cell(from));
          const values: Scalar[] = [];
          for (let row = from.r; row <= to.r; row++) {
            for (let column = from.c; column <= to.c; column++) values.push(getValue(target, XLSX.utils.encode_cell({ r: row, c: column })));
          }
          return values;
        }, step).parse() ?? 0;
        if (typeof value === 'number' && !Number.isFinite(value)) throw new UnavailableFormula();
        resolved.set(key, value);
        return value;
      } catch {
        unavailable.add(key);
        throw new UnavailableFormula();
      } finally {
        active.delete(key);
      }
    }
    if (cell.t === 'e' || cell.v instanceof Date) throw new UnavailableFormula();
    if (cell.t === 'z' || cell.v === undefined || cell.v === null) return null;
    if (typeof cell.v === 'number' || typeof cell.v === 'string' || typeof cell.v === 'boolean') return cell.v;
    throw new UnavailableFormula();
  };
  return (sheetName: string, address: string): SheetCellDisplay => {
    const cell = workbook.Sheets[sheetName]?.[address] as CellObject | undefined;
    const formulaText = cell?.f ?? (cell?.F ? workbook.Sheets[sheetName]?.[cell.F.split(':')[0]]?.f : undefined);
    const formula = formulaText ? `=${formulaText.replace(/^=/, '')}` : undefined;
    if (!cell || (!cell.f && !cell.F) || hasCache(sheetName, address, cell)) {
      return { text: cell ? cell.w ?? String(cell.v ?? '') : '', formula, pending: false };
    }
    try {
      const value = getValue(sheetName, address);
      const text = value === null ? '0' : typeof value === 'boolean' ? String(value).toUpperCase()
        : cell.z ? XLSX.SSF.format(String(cell.z), Number(value)) : String(value);
      return { text, formula, pending: false };
    } catch {
      return { text: '', formula, pending: true };
    }
  };
}
