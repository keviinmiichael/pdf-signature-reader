# Testing

The test suite is hermetic: it does not need any certificate or PDF outside the repository.

## Commands

- `npm test`: run all tests once
- `npm run test:watch`: watch mode
- `npm run test:ui`: Vitest UI
- `npm run generate:unsupported-fixtures`: regenerate `test/fixtures/pdfs/*.pdf` (needs OpenSSL, not needed to run the tests)

## How the fixtures work

`test/verifyPDF.test.ts` builds everything in memory on every run:

- `test/fixtures/pki.ts` creates a root, an intermediate and a signer certificate (RSA 2048) with chosen names, validity periods, `organizationIdentifier`, policies and QcCompliance.
- `test/fixtures/signedPdf.ts` builds a small PDF with a text stream and embeds a detached CMS signature, with a chosen `signingTime` and chosen embedded certificates. It also has a helper to modify the signed text.
- `test/fixtures/pdfs/ecdsa-signature.pdf` and `rsa-pss-signature.pdf` are committed because forge cannot create those signatures.

## Covered cases

- valid chain, root embedded and in the store, store with only the intermediate, signature that embeds only the signer certificate
- missing root (`CHAIN_UNTRUSTED`), missing intermediate, issuer that is not a CA
- forged chain with the same names as the trusted one (`CHAIN_SIGNATURE_INVALID`)
- modified document (`INTEGRITY_FAILED`)
- certificate expired now but valid at the signing time, expired at the signing time, no signing time attribute
- ECDSA and RSA-PSS (`UNSUPPORTED_ALGORITHM` as an error result)
- unparseable block in `caPath`, unreadable `caPath`
- overlapping verifications with different `caPath`
- content validation, unsigned PDF
- in every case `verified` is `false` if and only if `reasons` is not empty
