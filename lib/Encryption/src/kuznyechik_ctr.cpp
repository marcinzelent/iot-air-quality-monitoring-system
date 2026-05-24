#define _CRT_SECURE_NO_WARNINGS
#include "kuznyechik_ctr.h"
#include <string.h>

/* =========================================================================
 * Kuznyechik (Grasshopper) — GOST R 34.12-2015, RFC 7801
 *
 * Structure : Substitution-Permutation Network (SPN)
 * Block size: 128 bits (16 bytes)
 * Key size  : 256 bits (32 bytes)
 * Rounds	: 10  (9 full X-S-L rounds + 1 final X)
 *
 * Three transforms per round:
 *   X(k) — XOR state with round key k
 *   S	— byte substitution via PI[]
 *   L	— linear transform: apply R-step 16 times over GF(2^8)
 *
 * GF(2^8) reduction polynomial: p(x) = x^8 + x^7 + x^6 + x + 1  (0xc3)
 *
 * Key schedule: Feistel-like derivation of 10 x 128-bit round keys
 * from the 256-bit master key using 32 precomputed iteration constants.
 * ========================================================================= */

/* -------------------------------------------------------------------------
 * S-box PI — RFC 7801 §4.1, exact values
 * PI[i] = Pi'(i) for i = 0..255
 * ------------------------------------------------------------------------- */
static const uint8_t PI[256] = 
{
	252, 238, 221,  17, 207, 110,  49,  22, 251, 196, 250, 218,  35, 197,   4,  77,
	233, 119, 240, 219, 147,  46, 153, 186,  23,  54, 241, 187,  20, 205,  95, 193,
	249,  24, 101,  90, 226,  92, 239,  33, 129,  28,  60,  66, 139,   1, 142,  79,
	  5, 132,   2, 174, 227, 106, 143, 160,   6,  11, 237, 152, 127, 212, 211,  31,
	235,  52,  44,  81, 234, 200,  72, 171, 242,  42, 104, 162, 253,  58, 206, 204,
	181, 112,  14,  86,   8,  12, 118,  18, 191, 114,  19,  71, 156, 183,  93, 135,
	 21, 161, 150,  41,  16, 123, 154, 199, 243, 145, 120, 111, 157, 158, 178, 177,
	 50, 117,  25,  61, 255,  53, 138, 126, 109,  84, 198, 128, 195, 189,  13,  87,
	223, 245,  36, 169,  62, 168,  67, 201, 215, 121, 214, 246, 124,  34, 185,   3,
	224,  15, 236, 222, 122, 148, 176, 188, 220, 232,  40,  80,  78,  51,  10,  74,
	167, 151,  96, 115,  30,   0,  98,  68,  26, 184,  56, 130, 100, 159,  38,  65,
	173,  69,  70, 146,  39,  94,  85,  47, 140, 163, 165, 125, 105, 213, 149,  59,
	  7,  88, 179,  64, 134, 172,  29, 247,  48,  55, 107, 228, 136, 217, 231, 137,
	225,  27, 131,  73,  76,  63, 248, 254, 141,  83, 170, 144, 202, 216, 133,  97,
	 32, 113, 103, 164,  45,  43,   9,  91, 203, 155,  37, 208, 190, 229, 108,  82,
	 89, 166, 116, 210, 230, 244, 180, 192, 209, 102, 175, 194,  57,  75,  99, 182,
};

/* Inverse S-box PI_INV — RFC 7801 §4.1 */
static const uint8_t PI_INV[256] = {
	165,  45,  50, 143,  14,  48,  56, 192,  84, 230, 158,  57,  85, 126,  82, 145,
	100,   3,  87,  90,  28,  96,   7,  24,  33, 114, 168, 209,  41, 198, 164,  63,
	224,  39, 141,  12, 130, 234, 174, 180, 154,  99,  73, 229,  66, 228,  21, 183,
	200,   6, 112, 157,  65, 117,  25, 201, 170, 252,  77, 191,  42, 115, 132, 213,
	195, 175,  43, 134, 167, 177, 178,  91,  70, 211, 159, 253, 212,  15, 156,  47,
	155,  67, 239, 217, 121, 182,  83, 127, 193, 240,  35, 231,  37,  94, 181,  30,
	162, 223, 166, 254, 172,  34, 249, 226,  74, 188,  53, 202, 238, 120,   5, 107,
	 81, 225,  89, 163, 242, 113,  86,  17, 106, 137, 148, 101, 140, 187, 119,  60,
	123,  40, 171, 210,  49, 222, 196,  95, 204, 207, 118,  44, 184, 216,  46,  54,
	219, 105, 179,  20, 149, 190,  98, 161,  59,  22, 102, 233,  92, 108, 109, 173,
	 55,  97,  75, 185, 227, 186, 241, 160, 133, 131, 218,  71, 197, 176,  51, 250,
	150, 111, 110, 194, 246,  80, 255,  93, 169, 142,  23,  27, 151, 125, 236,  88,
	247,  31, 251, 124,   9,  13, 122, 103,  69, 135, 220, 232,  79,  29,  78,   4,
	235, 248, 243,  62,  61, 189, 138, 136, 221, 205,  11,  19, 152,   2, 147, 128,
	144, 208,  36,  52, 203, 237, 244, 206, 153,  16,  68,  64, 146,  58,   1,  38,
	 18,  26,  72, 104, 245, 129, 139, 199, 214,  32,  10,   8,   0,  76, 215, 116,
};

/* -------------------------------------------------------------------------
 * GF(2^8) multiply — reduction polynomial x^8+x^7+x^6+x+1 = 0xc3
 * ------------------------------------------------------------------------- */
static uint8_t gf_mul(uint8_t a, uint8_t b)
{
	uint8_t result = 0;
	while (b) {
		if (b & 1) result ^= a;
		a = (uint8_t)((a << 1) ^ (a & 0x80 ? 0xc3 : 0x00));
		b >>= 1;
	}
	return result;
}

/* -------------------------------------------------------------------------
 * L-transform linear coefficients — RFC 7801 §4.2
 * l(a15,...,a0) = sum(l_i * a_i) in GF(2^8)
 * Coefficients are indexed [15..0] matching a_15..a_0 in the RFC notation.
 * In our byte array index 0 is the leftmost (a_15) byte.
 * ------------------------------------------------------------------------- */
static const uint8_t L_VEC[16] = {
	148, 32, 133, 16, 194, 192, 1, 251, 1, 192, 194, 16, 133, 32, 148, 1
};

/*
 * R-step: one application of the LFSR.
 * Computes feedback = l(a), then shifts bytes right and inserts at [0].
 * State is stored big-endian: index 0 = a_15 (leftmost/highest).
 */
static void kuz_R(uint8_t a[16])
{
	uint8_t fb = 0;
	for (int i = 0; i < 16; i++)
		fb ^= gf_mul(a[i], L_VEC[i]);
	memmove(a + 1, a, 15);
	a[0] = fb;
}

/*
 * R_inv-step: inverse LFSR step.
 * Takes the leftmost byte as the feedback value, shifts bytes left,
 * and reconstructs the rightmost byte.
 * Since L_VEC[15] = 1 in GF(2^8), the inverse is straightforward.
 */
static void kuz_R_inv(uint8_t a[16])
{
	uint8_t fb = a[0];
	memmove(a, a + 1, 15);
	uint8_t s = 0;
	for (int i = 0; i < 15; i++)
		s ^= gf_mul(a[i], L_VEC[i]);
	a[15] = fb ^ s;
}

/* L-transform: 16 applications of R */
static void kuz_L(uint8_t a[16])
{
	for (int i = 0; i < 16; i++) kuz_R(a);
}

/* Inverse L-transform: 16 applications of R_inv
 * Kept for completeness; used if raw block decryption is ever needed. */
#pragma warning(suppress: 4505)
static void kuz_L_inv(uint8_t a[16])
{
	for (int i = 0; i < 16; i++) kuz_R_inv(a);
}

/* S-transform: substitute each byte forward */
static void kuz_S(uint8_t a[16])
{
	for (int i = 0; i < 16; i++) a[i] = PI[a[i]];
}

/* Inverse S-transform — kept for completeness */
#pragma warning(suppress: 4505)
static void kuz_S_inv(uint8_t a[16])
{
	for (int i = 0; i < 16; i++) a[i] = PI_INV[a[i]];
}

/* X-transform: XOR state with a 16-byte key */
static void kuz_X(uint8_t a[16], const uint8_t k[16])
{
	for (int i = 0; i < 16; i++) a[i] ^= k[i];
}

/* -------------------------------------------------------------------------
 * Key schedule — RFC 7801 §4.4
 *
 * The 256-bit key is split into K_1 (bytes 0-15) and K_2 (bytes 16-31).
 * Round keys K_1, K_2 are the first two; the remaining 8 pairs are derived
 * by applying the Feistel function F[C_i] 8 times per pair, where
 * C_i = L(e_i), the i-th iteration constant.
 * ------------------------------------------------------------------------- */
typedef struct {
	uint8_t rk[10][16];
} kuz_ctx_t;

/*
 * Compute iteration constant C[i] = L(e_{i+1}) where e_{i+1} is the
 * 16-byte vector with a 1 at position (15 - i) and 0s elsewhere,
 * using our big-endian byte ordering (index 0 = leftmost byte = a_15).
 */
static void kuz_make_C(uint8_t C[32][16])
{
	for (int i = 0; i < 32; i++) {
		memset(C[i], 0, 16);
		/* C_i = L(Vec_128(i)) where Vec_128(i) is the 128-bit big-endian
		 * representation of integer i (1-indexed: C_1..C_32). */
		uint32_t v = (uint32_t)(i + 1);
		C[i][15] = (uint8_t)(v);
		C[i][14] = (uint8_t)(v >>  8);
		C[i][13] = (uint8_t)(v >> 16);
		C[i][12] = (uint8_t)(v >> 24);
		kuz_L(C[i]);
	}
}

static void kuz_key_schedule(const uint8_t key[32], kuz_ctx_t *ctx)
{
	uint8_t C[32][16];
	kuz_make_C(C);

	uint8_t k0[16], k1[16];
	memcpy(k0, key,	  16);
	memcpy(k1, key + 16, 16);

	memcpy(ctx->rk[0], k0, 16);
	memcpy(ctx->rk[1], k1, 16);

	for (int i = 0; i < 4; i++) {
		/* F[C] applied 8 times, yielding one new key pair per pair of applications */
		for (int j = 0; j < 8; j++) {
			/* t = L(S(X(k0, C[8i+j]))) */
			uint8_t t[16];
			memcpy(t, k0, 16);
			kuz_X(t, C[8 * i + j]);
			kuz_S(t);
			kuz_L(t);
			/* Feistel: new_k0 = t XOR k1, new_k1 = k0 */
			kuz_X(t, k1);
			memcpy(k1, k0, 16);
			memcpy(k0, t,  16);
		}
		if (2 * i + 2 < 10) memcpy(ctx->rk[2 * i + 2], k0, 16);
		if (2 * i + 3 < 10) memcpy(ctx->rk[2 * i + 3], k1, 16);
	}
}

/* -------------------------------------------------------------------------
 * Block encrypt — RFC 7801 §4.5.1
 * E(k,a) = X[K_10] L S X[K_9] ... L S X[K_1](a)
 * i.e. 9 rounds of (X, S, L) then a final X
 * ------------------------------------------------------------------------- */
static void kuz_block_enc(const uint8_t in[16],
						   const kuz_ctx_t *ctx,
						   uint8_t out[16])
{
	uint8_t a[16];
	memcpy(a, in, 16);

	for (int i = 0; i < 9; i++) {
		kuz_X(a, ctx->rk[i]);
		kuz_S(a);
		kuz_L(a);
	}
	kuz_X(a, ctx->rk[9]);

	memcpy(out, a, 16);
}


/* -------------------------------------------------------------------------
 * RNG — ESP32 hardware or host fallback
 * ------------------------------------------------------------------------- */
#ifdef ESP_PLATFORM
#  include "esp_random.h"
static void kuz_random_bytes(uint8_t *buf, size_t len)
{
	size_t i = 0;
	while (i < len) {
		uint32_t r = esp_random();
		size_t chunk = len - i;
		if (chunk > 4) chunk = 4;
		memcpy(buf + i, &r, chunk);
		i += chunk;
	}
}
#else
#  include <stdlib.h>
static void kuz_random_bytes(uint8_t *buf, size_t len)
{
	for (size_t i = 0; i < len; i++)
		buf[i] = (uint8_t)(rand() & 0xFF);
}
#endif

/* -------------------------------------------------------------------------
 * CTR keystream
 *
 * Counter block layout (16 bytes):
 *   [ nonce (8 bytes, big-endian) | block_counter (8 bytes, big-endian) ]
 *
 * A 64-bit counter covers 2^64 blocks = 2^68 bytes — practically unlimited.
 * ------------------------------------------------------------------------- */
static void kuz_ctr_keystream(const uint8_t   nonce[KUZNYECHIK_NONCE_SIZE],
							   const kuz_ctx_t *ctx,
							   uint8_t		 *out,
							   size_t		   out_len)
{
	uint8_t  counter_block[KUZNYECHIK_BLOCK_SIZE];
	uint8_t  keystream_block[KUZNYECHIK_BLOCK_SIZE];
	uint64_t ctr = 0;

	memcpy(counter_block, nonce, KUZNYECHIK_NONCE_SIZE);

	size_t offset = 0;
	while (offset < out_len) {
		/* Write 64-bit big-endian counter into bytes [8..15] */
		counter_block[ 8] = (uint8_t)(ctr >> 56);
		counter_block[ 9] = (uint8_t)(ctr >> 48);
		counter_block[10] = (uint8_t)(ctr >> 40);
		counter_block[11] = (uint8_t)(ctr >> 32);
		counter_block[12] = (uint8_t)(ctr >> 24);
		counter_block[13] = (uint8_t)(ctr >> 16);
		counter_block[14] = (uint8_t)(ctr >>  8);
		counter_block[15] = (uint8_t)(ctr);

		kuz_block_enc(counter_block, ctx, keystream_block);

		size_t chunk = out_len - offset;
		if (chunk > KUZNYECHIK_BLOCK_SIZE) chunk = KUZNYECHIK_BLOCK_SIZE;
		memcpy(out + offset, keystream_block, chunk);

		offset += chunk;
		ctr++;
	}
}

/* -------------------------------------------------------------------------
 * Public API
 * ------------------------------------------------------------------------- */

void kuznyechik_ctr_enc(const uint8_t *m,  size_t m_len,
						 const uint8_t  k[KUZNYECHIK_KEY_SIZE],
							   uint8_t *c,  size_t *c_len)
{
	kuz_ctx_t ctx;
	kuz_key_schedule(k, &ctx);

	/* Generate and prepend a fresh random nonce */
	uint8_t nonce[KUZNYECHIK_NONCE_SIZE];
	kuz_random_bytes(nonce, KUZNYECHIK_NONCE_SIZE);
	memcpy(c, nonce, KUZNYECHIK_NONCE_SIZE);

	/* Generate keystream and XOR with plaintext */
	uint8_t *payload = c + KUZNYECHIK_NONCE_SIZE;
	kuz_ctr_keystream(nonce, &ctx, payload, m_len);
	for (size_t i = 0; i < m_len; i++)
		payload[i] ^= m[i];

	*c_len = m_len + KUZNYECHIK_NONCE_SIZE;
}

int kuznyechik_ctr_dec(const uint8_t *c,  size_t c_len,
						const uint8_t  k[KUZNYECHIK_KEY_SIZE],
							  uint8_t *m,  size_t *m_len)
{
	if (c_len < KUZNYECHIK_NONCE_SIZE)
		return -1;

	kuz_ctx_t ctx;
	kuz_key_schedule(k, &ctx);

	const uint8_t *nonce   = c;
	const uint8_t *payload = c + KUZNYECHIK_NONCE_SIZE;
	size_t		 pay_len = c_len - KUZNYECHIK_NONCE_SIZE;

	/* Regenerate same keystream and XOR to recover plaintext */
	kuz_ctr_keystream(nonce, &ctx, m, pay_len);
	for (size_t i = 0; i < pay_len; i++)
		m[i] ^= payload[i];

	*m_len = pay_len;
	return 0;
}
