#define _CRT_SECURE_NO_WARNINGS
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include "kuznyechik_ctr.h"

/*
 * If your message is shorter than 64 characters, change the MSG_LEN value below
 * and pass the needed amount instead of 64 (e.g. 20 bytes).
 */
#define MSG_LEN 64 

static int test_single_message(void)
{
	/* === FOR TESTING === */
	size_t  clen; 	/* Declaration of variable for the actual length of the ciphertext */
	size_t  mlen;	/* Declaration of variable for the actual length of the recovered plaintext */
	/* =================== */
	
	/* ### INTERFACE EXAMPLE ### */
	
	static const uint8_t key[KUZNYECHIK_KEY_SIZE] = {	/* Encryption key */
		0xa3,0x4f,0x2b,0x8c,0x71,0xe6,0x90,0x15,0xd4,0x38,0xbc,0x7e,0x52,0x1a,0xf9,0x63,
		0x8d,0x20,0xc7,0x56,0x4b,0xe3,0x9f,0x01,0x77,0xda,0x6c,0x85,0x3e,0x94,0xb2,0x40,
	};
	
	/* === Encryption === */
	static const char message[MSG_LEN] = {"The quick brown fox jumps over the lazy dog. Pack my box!!!"};	/* Message to be encrypted */
	
	uint8_t ciphertext[MSG_LEN + KUZNYECHIK_NONCE_SIZE];	/* Buffer to store the ciphertext and nonce */
	
	kuznyechik_ctr_enc((const uint8_t *)message, MSG_LEN, key, ciphertext, &clen);	/* Calling encryption function */
	/* ================== */
	
	/* --- Decryption --- */
	uint8_t recovered[MSG_LEN];	/* Buffer to store the recovered plaintext and nonce */
	
	int return_code = kuznyechik_ctr_dec(ciphertext, clen, key, recovered, &mlen);	/* Calling decryption function */
	/* ------------------ */
	
	/* ######################### */

	/* === FOR TESTING === */
	return print_and_verify(key, message, 64, ciphertext, clen, recovered, mlen, return_code);
	/* =================== */
}

/* -------------------------------------------------------------------------
 * Functions for validation (printing to console)
 * ------------------------------------------------------------------------- */

static int print_and_verify(
	const uint8_t *key,
	const char    *message,    size_t message_len,
	const uint8_t *ciphertext, size_t clen,
	const uint8_t *recovered,  size_t mlen,
	int            return_code)
{
	printf("Key:        ");
	for (size_t i = 0; i < KUZNYECHIK_KEY_SIZE; i++) printf("%02x", key[i]);
 
	printf("\nPlaintext:  %.*s", (int)message_len, message);
 
	printf("\nCiphertext: ");
	for (size_t i = 0; i < clen; i++) printf("%02x", ciphertext[i]);
	printf("\n");
 
	printf("\nDecrypted:  ");
	if (return_code != 0 || mlen != message_len || memcmp(recovered, (const uint8_t *)message, message_len) != 0) {
		printf("(failed)\n");
		printf("[FAIL] single_message\n");
		return 0;
	}
 
	printf("%.*s\n", (int)mlen, (const char *)recovered);
	printf("[PASS] single_message\n");
	return 1;
}

int main(void)
{
	int result = test_single_message();
	printf("\n%s\n", result ? "1/1 tests passed" : "0/1 tests passed");
	return result ? 0 : 1;
}
