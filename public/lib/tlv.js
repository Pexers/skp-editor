// model.dat is a tree of records: 2-byte tag, 4-byte length, then the value.
// A value is either raw data or a sequence of child records. Children are only
// parsed on demand, and untouched subtrees are written back byte-for-byte.
import { u16, u32, setU16, setU32, utf8, text } from './bytes.js';

const HEADER = 6;
const toBytes = (v) => (typeof v === 'string' ? utf8(v) : v);

export class TlvNode {
  constructor(tag, value, children = null) {
    this.tag = tag;
    this._value = value;
    this._children = children;
  }

  static leaf(tag, value) {
    return new TlvNode(tag, toBytes(value));
  }

  static container(tag, children) {
    return new TlvNode(tag, null, children);
  }

  static parseSequence(buf) {
    const out = [];
    let p = 0;
    while (p < buf.length) {
      if (buf.length - p < HEADER) return null;
      const tag = u16(buf, p);
      const len = u32(buf, p + 2);
      if (p + HEADER + len > buf.length) return null;
      out.push(new TlvNode(tag, buf.subarray(p + HEADER, p + HEADER + len)));
      p += HEADER + len;
    }
    return out;
  }

  children() {
    if (this._children === null) {
      const parsed = TlvNode.parseSequence(this._value);
      if (!parsed) throw new Error(`Record 0x${this.tag.toString(16)} is not a container.`);
      this._children = parsed;
      this._value = null;
    }
    return this._children;
  }

  tryChildren() {
    try {
      return this.children();
    } catch {
      return null;
    }
  }

  child(tag) {
    return this.children().find((c) => c.tag === tag);
  }

  _valueLength() {
    return this._children === null ? this._value.length : this._children.reduce((n, c) => n + HEADER + c._valueLength(), 0);
  }

  // Writes the record into `out` at `at` and returns the position after it.
  _writeTo(out, at) {
    const len = this._valueLength();
    setU16(out, at, this.tag);
    setU32(out, at + 2, len);
    let p = at + HEADER;
    if (this._children === null) {
      out.set(this._value, p);
      return p + len;
    }
    for (const c of this._children) p = c._writeTo(out, p);
    return p;
  }

  get value() {
    if (this._children === null) return this._value;
    const out = new Uint8Array(this._valueLength());
    let p = 0;
    for (const c of this._children) p = c._writeTo(out, p);
    return out;
  }

  text() {
    return text(this.value);
  }

  setValue(value) {
    this._value = toBytes(value);
    this._children = null;
  }

  serialize() {
    const out = new Uint8Array(HEADER + this._valueLength());
    this._writeTo(out, 0);
    return out;
  }

  static parseRoot(buf) {
    const nodes = TlvNode.parseSequence(buf);
    if (!nodes || nodes.length !== 1) throw new Error('Unrecognised model.dat layout.');
    return nodes[0];
  }
}
