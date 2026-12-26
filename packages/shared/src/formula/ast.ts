// Узлы AST формулы. Иммутабельные (readonly) структуры —
// дерево строится один раз парсером и не мутируется интерпретатором.

export type Node =
  | NumberLiteral
  | StringLiteral
  | BoolLiteral
  | NullLiteral
  | Identifier
  | UnaryExpr
  | BinaryExpr
  | LogicalExpr
  | CallExpr;

export interface NumberLiteral {
  readonly kind: 'number';
  readonly value: number;
}

export interface StringLiteral {
  readonly kind: 'string';
  readonly value: string;
}

export interface BoolLiteral {
  readonly kind: 'bool';
  readonly value: boolean;
}

export interface NullLiteral {
  readonly kind: 'null';
}

/** Ссылка на значение из scope. path — сегменты точечного пути. */
export interface Identifier {
  readonly kind: 'ident';
  readonly path: readonly string[];
  /** Полное имя-ссылка (`dataTag.smeta.total`). */
  readonly name: string;
}

export interface UnaryExpr {
  readonly kind: 'unary';
  readonly op: '-' | '!';
  readonly arg: Node;
}

/** Арифметика и сравнения: + - * / % > >= < <= == != */
export interface BinaryExpr {
  readonly kind: 'binary';
  readonly op: string;
  readonly left: Node;
  readonly right: Node;
}

/** Короткозамкнутые логические: && || */
export interface LogicalExpr {
  readonly kind: 'logical';
  readonly op: '&&' | '||';
  readonly left: Node;
  readonly right: Node;
}

/** Вызов функции. name — в верхнем регистре (имена регистронезависимы). */
export interface CallExpr {
  readonly kind: 'call';
  readonly name: string;
  readonly args: readonly Node[];
}
