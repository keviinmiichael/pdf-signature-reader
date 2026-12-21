import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import verifyPDF from '../verifyPDF';
import extractSignature from '../helpers/extractSignature';
import { createIdentity, createPki, toPem, Pki } from './fixtures/pki';
import { createSignedPdf, embedSignature, tamperSignedText, SIGNED_TEXT } from './fixtures/signedPdf';

let workDirectory: string;

function writeStore(name: string, content: string): string {
    const storePath = path.join(workDirectory, name);
    fs.writeFileSync(storePath, content);
    return storePath;
}

function expectReasonsConsistent(result: any): void {
    expect(result.verified === false).toBe(result.reasons.length > 0);
    for (const signature of result.signatures ?? []) {
        expect(signature.verified === false).toBe(signature.reasons.length > 0);
    }
}

describe('verifyPDF chain, integrity and expiry', () => {
    let pki: Pki;
    let rootStorePath: string;

    beforeAll(() => {
        workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-signature-reader-'));
        pki = createPki({ root: 'Test Root CA', intermediate: 'Test Intermediate CA', leaf: 'Test Signer' });
        rootStorePath = writeStore('root.pem', toPem(pki.root));
    });

    afterAll(() => {
        fs.rmSync(workDirectory, { recursive: true, force: true });
    });

    it('verifies a chain that ends in a trust anchor of the store', async () => {
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
        const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });

        expect(result.verified).toBe(true);
        expect(result.authenticity).toBe(true);
        expect(result.integrity).toBe(true);
        expect(result.expired).toBe(false);
        expect(result.reasons).toEqual([]);
        expect(result.warnings).toEqual([]);
        expect(result.signatures).toHaveLength(1);
        expect(result.signatures[0].reasons).toEqual([]);
        expect(result.signatures[0].meta.certs[0].clientCertificate).toBe(true);
        expect(result.signatures[0].meta.certs[0].issuedTo.commonName).toBe('Test Signer');
        expectReasonsConsistent(result);
    });

    it('verifies when the root is embedded and also present in the store', async () => {
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate, pki.root] });
        const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });

        expect(result.verified).toBe(true);
        expectReasonsConsistent(result);
    });

    it('verifies when the store holds only the intermediate CA', async () => {
        const intermediateStore = writeStore('intermediate.pem', toPem(pki.intermediate));
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf] });
        const result: any = await verifyPDF(pdf, { caPath: intermediateStore, caValidation: 'custom' });

        expect(result.verified).toBe(true);
        expectReasonsConsistent(result);
    });

    it('rejects a chain whose root is not in the store with CHAIN_UNTRUSTED', async () => {
        const otherPki = createPki({ root: 'Other Root CA', intermediate: 'Other Intermediate CA', leaf: 'Other Signer' });
        const otherStore = writeStore('other-root.pem', toPem(otherPki.root));
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate, pki.root] });
        const result: any = await verifyPDF(pdf, { caPath: otherStore, caValidation: 'custom' });

        expect(result.verified).toBe(false);
        expect(result.authenticity).toBe(false);
        expect(result.integrity).toBe(true);
        expect(result.reasons).toEqual(['CHAIN_UNTRUSTED']);
        expectReasonsConsistent(result);
    });

    it('rejects a chain with a missing intermediate with CHAIN_UNTRUSTED', async () => {
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf] });
        const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });

        expect(result.verified).toBe(false);
        expect(result.reasons).toEqual(['CHAIN_UNTRUSTED']);
        expectReasonsConsistent(result);
    });

    it('rejects an empty or unreadable trust store and reports a warning', async () => {
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
        const result: any = await verifyPDF(pdf, {
            caPath: path.join(workDirectory, 'does-not-exist.pem'),
            caValidation: 'custom',
        });

        expect(result.verified).toBe(false);
        expect(result.reasons).toEqual(['CHAIN_UNTRUSTED']);
        expect(result.warnings).toEqual(['TRUST_STORE_UNREADABLE']);
        expectReasonsConsistent(result);
    });

    it('rejects a forged chain with the same DNs as the trusted one with CHAIN_SIGNATURE_INVALID', async () => {
        const attacker = createPki({ root: 'Test Root CA', intermediate: 'Test Intermediate CA', leaf: 'Test Signer' });
        const withoutRoot = createSignedPdf({ signer: attacker.leaf, embedded: [attacker.leaf, attacker.intermediate] });
        const withRoot = createSignedPdf({
            signer: attacker.leaf,
            embedded: [attacker.leaf, attacker.intermediate, attacker.root],
        });

        for (const pdf of [withoutRoot, withRoot]) {
            const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });
            expect(result.verified).toBe(false);
            expect(result.authenticity).toBe(false);
            expect(result.reasons).toEqual(['CHAIN_SIGNATURE_INVALID']);
            expectReasonsConsistent(result);
        }
    });

    it('does not accept an issuer that is not a CA', async () => {
        const endEntityIssuer = createIdentity({ commonName: 'Not A CA', isCa: false, issuer: pki.root });
        const leaf = createIdentity({ commonName: 'Signer Below End Entity', isCa: false, issuer: endEntityIssuer });
        const pdf = createSignedPdf({ signer: leaf, embedded: [leaf, endEntityIssuer] });
        const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });

        expect(result.verified).toBe(false);
        expect(result.reasons).toEqual(['CHAIN_UNTRUSTED']);
        expectReasonsConsistent(result);
    });

    it('reports INTEGRITY_FAILED when the signed document was modified', async () => {
        const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
        const result: any = await verifyPDF(tamperSignedText(pdf), { caPath: rootStorePath, caValidation: 'custom' });

        expect(result.verified).toBe(false);
        expect(result.integrity).toBe(false);
        expect(result.authenticity).toBe(true);
        expect(result.reasons).toEqual(['INTEGRITY_FAILED']);
        expectReasonsConsistent(result);
    });

    describe('validity evaluated at signing time', () => {
        const expiredLeafPki = (): Pki =>
            createPki(
                { root: 'Test Root CA', intermediate: 'Test Intermediate CA', leaf: 'Expired Signer' },
                { notBefore: new Date('2015-01-01T00:00:00Z'), notAfter: new Date('2016-01-01T00:00:00Z') }
            );

        it('accepts a certificate that expired after the signing time', async () => {
            const expiredPki = expiredLeafPki();
            const store = writeStore('expired-root.pem', toPem(expiredPki.root));
            const pdf = createSignedPdf({
                signer: expiredPki.leaf,
                embedded: [expiredPki.leaf, expiredPki.intermediate],
                signingTime: new Date('2015-06-01T00:00:00Z'),
            });
            const result: any = await verifyPDF(pdf, { caPath: store, caValidation: 'custom' });

            expect(result.verified).toBe(true);
            expect(result.expired).toBe(false);
            expect(result.reasons).toEqual([]);
        });

        it('rejects a certificate that was already expired at the signing time', async () => {
            const expiredPki = expiredLeafPki();
            const store = writeStore('expired-root-late.pem', toPem(expiredPki.root));
            const pdf = createSignedPdf({
                signer: expiredPki.leaf,
                embedded: [expiredPki.leaf, expiredPki.intermediate],
                signingTime: new Date('2017-06-01T00:00:00Z'),
            });
            const result: any = await verifyPDF(pdf, { caPath: store, caValidation: 'custom' });

            expect(result.verified).toBe(false);
            expect(result.expired).toBe(true);
            expect(result.reasons).toEqual(['CERT_EXPIRED_AT_SIGNING']);
            expectReasonsConsistent(result);
        });

        it('falls back to the current time when there is no signing time attribute', async () => {
            const expiredPki = expiredLeafPki();
            const store = writeStore('expired-root-no-time.pem', toPem(expiredPki.root));
            const pdf = createSignedPdf({
                signer: expiredPki.leaf,
                embedded: [expiredPki.leaf, expiredPki.intermediate],
                signingTime: null,
            });
            const result: any = await verifyPDF(pdf, { caPath: store, caValidation: 'custom' });

            expect(result.expired).toBe(true);
            expect(result.reasons).toEqual(['CERT_EXPIRED_AT_SIGNING']);
        });
    });

    describe('additive certificate fields', () => {
        it('exposes organizationIdentifier, policy OIDs and QcCompliance', async () => {
            const qualifiedPki = createPki(
                { root: 'Test Root CA', intermediate: 'Test Intermediate CA', leaf: 'Qualified Signer' },
                { organizationIdentifier: 'VATES-A00000000', policyOids: ['1.3.6.1.4.1.99999.1', '0.4.0.194112.1.0'], qcCompliance: true }
            );
            const store = writeStore('qualified-root.pem', toPem(qualifiedPki.root));
            const pdf = createSignedPdf({ signer: qualifiedPki.leaf, embedded: [qualifiedPki.leaf, qualifiedPki.intermediate] });
            const result: any = await verifyPDF(pdf, { caPath: store, caValidation: 'custom' });

            const [signerCertificate, intermediateCertificate] = result.signatures[0].meta.certs;
            expect(signerCertificate.issuedTo.organizationIdentifier).toBe('VATES-A00000000');
            expect(signerCertificate.policyOids).toEqual(['1.3.6.1.4.1.99999.1', '0.4.0.194112.1.0']);
            expect(signerCertificate.qcCompliance).toBe(true);
            expect(intermediateCertificate.policyOids).toEqual([]);
            expect(intermediateCertificate.qcCompliance).toBe(false);
        });
    });

    describe('trust store handling', () => {
        it('reports an unparseable certificate block without failing the verification', async () => {
            const storeWithCorruptBlock = writeStore(
                'corrupt-block.pem',
                `${toPem(pki.root)}\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n`
            );
            const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
            const result: any = await verifyPDF(pdf, { caPath: storeWithCorruptBlock, caValidation: 'custom' });

            expect(result.verified).toBe(true);
            expect(result.warnings).toEqual(['TRUST_STORE_CERTIFICATE_UNPARSEABLE']);
            expect(result.trustStoreSkippedCertificates).toBe(1);
        });

        it('keeps the trust store of overlapping verifications independent', async () => {
            const otherPki = createPki({ root: 'Other Root CA', intermediate: 'Other Intermediate CA', leaf: 'Other Signer' });
            const otherStore = writeStore('concurrent-other-root.pem', toPem(otherPki.root));
            const pdfForRoot = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
            const pdfForOtherRoot = createSignedPdf({ signer: otherPki.leaf, embedded: [otherPki.leaf, otherPki.intermediate] });
            const contentValidations = [{ type: 'text', text: SIGNED_TEXT, match: 'contains' }];

            const results: any[] = await Promise.all([
                verifyPDF(pdfForRoot, { caPath: rootStorePath, caValidation: 'custom', contentValidations }),
                verifyPDF(pdfForOtherRoot, { caPath: otherStore, caValidation: 'custom' }),
                verifyPDF(pdfForRoot, { caPath: otherStore, caValidation: 'custom' }),
                verifyPDF(pdfForOtherRoot, { caPath: rootStorePath, caValidation: 'custom' }),
            ]);

            expect(results[0].contentValidation.valid).toBe(true);
            expect(results.map(result => result.verified)).toEqual([true, true, false, false]);
            expect(results[2].reasons).toEqual(['CHAIN_UNTRUSTED']);
            expect(results[3].reasons).toEqual(['CHAIN_UNTRUSTED']);
        });
    });

    describe('unsupported signature algorithms', () => {
        it.each(['ecdsa-signature.pdf', 'rsa-pss-signature.pdf'])('reports UNSUPPORTED_ALGORITHM for %s without crashing', async fileName => {
            const pdf = fs.readFileSync(path.join(__dirname, 'fixtures', 'pdfs', fileName));
            const result: any = await verifyPDF(pdf, { caPath: rootStorePath, caValidation: 'custom' });

            expect(result.verified).toBe(false);
            expect(result.reasons).toEqual(['UNSUPPORTED_ALGORITHM']);
            expect(result.error).toBeInstanceOf(Error);
            expect(result.signatures).toEqual([]);
            expectReasonsConsistent(result);
        });
    });

    it('verifies an RSA signer certificate issued by a CA with an EC key', async () => {
        const fixtures = path.join(__dirname, 'fixtures', 'pdfs');
        const pdf = fs.readFileSync(path.join(fixtures, 'ec-issued-leaf.pdf'));
        const result: any = await verifyPDF(pdf, { caPath: path.join(fixtures, 'ec-issuer-ca.pem'), caValidation: 'custom' });

        expect(result.verified).toBe(true);
        expect(result.reasons).toEqual([]);
    });

    it('keeps a trailing zero byte that belongs to the signature container', () => {
        const container = Buffer.from('3003020100', 'hex');
        const { signatureStr } = extractSignature(embedSignature(() => container));

        expect(Buffer.from(signatureStr[0], 'binary').equals(container)).toBe(true);
    });

    describe('other outcomes', () => {
        it('reports CONTENT_VALIDATION_FAILED when the expected text is missing', async () => {
            const pdf = createSignedPdf({ signer: pki.leaf, embedded: [pki.leaf, pki.intermediate] });
            const options = { caPath: rootStorePath, caValidation: 'custom' };
            const present: any = await verifyPDF(pdf, {
                ...options,
                contentValidations: [{ type: 'text', text: SIGNED_TEXT, match: 'contains' }],
            });
            expect(present.contentValidation.valid).toBe(true);
            expect(present.verified).toBe(true);

            const result: any = await verifyPDF(pdf, {
                ...options,
                contentValidations: [{ type: 'text', text: 'text that is not in the document', match: 'contains' }],
            });

            expect(result.verified).toBe(false);
            expect(result.contentValidation.valid).toBe(false);
            expect(result.reasons).toEqual(['CONTENT_VALIDATION_FAILED']);
            expect('error' in result).toBe(false);
        });

        it('reports NO_SIGNATURE for a document without signature as an error result', async () => {
            const result: any = await verifyPDF(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF'), {});

            expect('error' in result).toBe(true);
            expect(result.verified).toBe(false);
            expect(result.reasons).toEqual(['NO_SIGNATURE']);
        });
    });
});
