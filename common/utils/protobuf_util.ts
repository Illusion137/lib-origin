export interface ProtoField {
	field: number;
	wire: number;
	data?: Uint8Array;
}

export function read_varint(bytes: Uint8Array, offset: number): [value: number, next: number] | undefined {
	let value = 0;
	for (let shift = 0; offset < bytes.length && shift < 35; shift += 7) {
		const byte = bytes[offset++];
		value += (byte & 0x7f) * 2 ** shift;
		if ((byte & 0x80) === 0) return [value, offset];
	}
	return undefined;
}

export function parse_protobuf_fields(bytes: Uint8Array): ProtoField[] | string {
	const fields: ProtoField[] = [];
	let offset = 0;
	while (offset < bytes.length) {
		const tag = read_varint(bytes, offset);
		if (tag === undefined) return 'truncated tag';
		const field = Math.floor(tag[0] / 8), wire = tag[0] % 8;
		if (field === 0) return 'field 0';
		offset = tag[1];
		if (wire === 0) {
			const value = read_varint(bytes, offset);
			if (value === undefined) return `truncated varint in field ${field}`;
			offset = value[1];
			fields.push({ field, wire });
		} else if (wire === 2) {
			const length = read_varint(bytes, offset);
			if (length === undefined || length[1] + length[0] > bytes.length) return `truncated bytes in field ${field}`;
			fields.push({ field, wire, data: bytes.subarray(length[1], length[1] + length[0]) });
			offset = length[1] + length[0];
		} else if (wire === 1 || wire === 5) {
			offset += wire === 1 ? 8 : 4;
			if (offset > bytes.length) return `truncated fixed in field ${field}`;
			fields.push({ field, wire });
		} else return `invalid wire type ${wire} in field ${field}`;
	}
	return fields;
}
