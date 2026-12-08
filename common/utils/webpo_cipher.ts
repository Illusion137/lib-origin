import { read_u32_be } from '@common/utils/bytes_util';

export interface WebPoCipher {
	key: number[];
	delta: number;
	rounds: number;
}

export function xtea_encrypt_block(cipher: WebPoCipher, v0: number, v1: number): number[] {
	const { key, delta, rounds } = cipher;
	let V = v0 >>> 0, a = v1 >>> 0;
	const stop = (delta * rounds) >>> 0;
	for (let r = 0; r !== stop; r = (r + delta) >>> 0) {
		V = (V + ((((a << 4) ^ (a >>> 5)) + a) ^ (r + key[r & 3]))) >>> 0;
		a = (a + ((((V << 4) ^ (V >>> 5)) + V) ^ ((r + delta) + key[(r + delta) >>> 11 & 3]))) >>> 0;
	}
	return [V >>> 24 & 255, V >> 16 & 255, V >> 8 & 255, V & 255, a >>> 24 & 255, a >> 16 & 255, a >> 8 & 255, a & 255];
}

export function cfb_xtea_decrypt(cipher: WebPoCipher, iv: Uint8Array, ciphertext: Uint8Array): Uint8Array {
	const feedback = new Uint8Array(iv.length + ciphertext.length);
	feedback.set(iv, 0);
	feedback.set(ciphertext, iv.length);
	const out = new Uint8Array(ciphertext.length);
	let keystream: number[] = [];
	for (let i = 0; i < ciphertext.length; i++) {
		if ((i & 7) === 0) keystream = xtea_encrypt_block(cipher, read_u32_be(feedback, iv.length + i - 8), read_u32_be(feedback, iv.length + i - 4));
		out[i] = ciphertext[i] ^ keystream[i & 7];
	}
	return out;
}

export function signal_cipher_block(round_const: number, rounds: number, p: number, key_word: number, key_prev: number, d: number): number[] {
	let m = key_word | 0, w = key_prev | 0, P = p >>> 0, D = d >>> 0;
	for (let n = 0; n < rounds; n++) {
		P = (P >>> 8 | P << 24) >>> 0;
		P = (P + (D | 0)) >>> 0;
		P = (P ^ ((m + round_const) | 0)) >>> 0;
		w = (w >>> 8 | w << 24) >>> 0;
		D = (D << 3 | D >>> 29) >>> 0;
		D = (D ^ P) >>> 0;
		w = (w + (m | 0)) >>> 0;
		w = (w ^ ((n + round_const) | 0)) >>> 0;
		m = (m << 3 | m >>> 29) >>> 0;
		m = (m ^ w) >>> 0;
	}
	return [D >>> 24 & 255, D >> 16 & 255, D >> 8 & 255, D & 255, P >>> 24 & 255, P >> 16 & 255, P >> 8 & 255, P & 255];
}
