'use strict';

// model.dat is a tree of records: 2-byte tag, 4-byte length, then the value.
// A value is either raw data or a sequence of child records. Children are only
// parsed on demand, and untouched subtrees are written back byte-for-byte.
const HEADER = 6;

class TlvNode {
  constructor(tag, value, children = null) {
    this.tag = tag;
    this._value = value;
    this._children = children;
  }

  static leaf(tag, value) {
    return new TlvNode(tag, Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'));
  }

  static container(tag, children) {
    return new TlvNode(tag, null, children);
  }

  static parseSequence(buf) {
    const out = [];
    let p = 0;
    while (p < buf.length) {
      if (buf.length - p < HEADER) return null;
      const tag = buf.readUInt16LE(p);
      const len = buf.readUInt32LE(p + 2);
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

  get value() {
    return this._children === null ? this._value : Buffer.concat(this._children.map((c) => c.serialize()));
  }

  text() {
    return this.value.toString('utf8');
  }

  setValue(value) {
    this._value = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    this._children = null;
  }

  serialize() {
    const value = this.value;
    const header = Buffer.alloc(HEADER);
    header.writeUInt16LE(this.tag, 0);
    header.writeUInt32LE(value.length, 2);
    return Buffer.concat([header, value]);
  }

  static parseRoot(buf) {
    const nodes = TlvNode.parseSequence(buf);
    if (!nodes || nodes.length !== 1) throw new Error('Unrecognised model.dat layout.');
    return nodes[0];
  }
}

module.exports = { TlvNode };
