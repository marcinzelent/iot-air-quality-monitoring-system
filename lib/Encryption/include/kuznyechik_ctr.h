#pragma once
#include <stdint.h>
#include <stddef.h>

/**
 * Kuznyechik (GOST R 34.12-2015) in CTR mode — RFC 7801
 *
 * Block size : 16 bytes (128 bits)
 * Key size   : 32 bytes (256 bits)
 * Nonce size : 8 bytes  — prepended to ciphertext automatically
 *
 * Enc(m, m_len, k, c, c_len)
 *   Encrypts m_len bytes of plaintext m under key k.
 *   Output buffer c must be at least (m_len + KUZNYECHIK_NONCE_SIZE) bytes.
 *   c_len is set to the actual output length on return.
 *
 * Dec(c, c_len, k, m, m_len)
 *   Decrypts c_len bytes of ciphertext c under key k.
 *   The first KUZNYECHIK_NONCE_SIZE bytes of c are the nonce (plaintext).
 *   Output buffer m must be at least (c_len - KUZNYECHIK_NONCE_SIZE) bytes.
 *   m_len is set to the actual output length on return.
 *   Returns 0 on success, -1 if c_len < KUZNYECHIK_NONCE_SIZE.
 */

#define KUZNYECHIK_KEY_SIZE	32
#define KUZNYECHIK_BLOCK_SIZE  16
#define KUZNYECHIK_NONCE_SIZE   8

/**
 * Encrypt plaintext m of length m_len.
 * c must be at least (m_len + KUZNYECHIK_NONCE_SIZE) bytes.
 */
void kuznyechik_ctr_enc(const uint8_t *m,  size_t m_len,
						 const uint8_t  k[KUZNYECHIK_KEY_SIZE],
							   uint8_t *c,  size_t *c_len);

/**
 * Decrypt ciphertext c of length c_len.
 * m must be at least (c_len - KUZNYECHIK_NONCE_SIZE) bytes.
 * Returns 0 on success, -1 if c_len < KUZNYECHIK_NONCE_SIZE.
 */
int kuznyechik_ctr_dec(const uint8_t *c,  size_t c_len,
						const uint8_t  k[KUZNYECHIK_KEY_SIZE],
							  uint8_t *m,  size_t *m_len);
