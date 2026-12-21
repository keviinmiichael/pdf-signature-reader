import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { X509Certificate } from 'crypto';

const BUNDLE_PATH = path.join(__dirname, '..', 'trust', 'es-tsl-qc.pem');

function bundleCertificates(): X509Certificate[] {
    const pemText = fs.readFileSync(BUNDLE_PATH, 'utf8');
    const blocks = pemText.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
    return blocks.map(block => new X509Certificate(block));
}

function findByCommonName(certificates: X509Certificate[], commonName: string): X509Certificate | undefined {
    return certificates.find(certificate => certificate.subject.split('\n').includes(`CN=${commonName}`));
}

describe('Spanish trusted list bundle', () => {
    it.each(['AC DNIE 004', 'AC DNIE 005', 'AC DNIE 006'])(
        'holds the DNIe subordinate CA %s, signed by AC RAIZ DNIE 2 of the bundle',
        commonName => {
            const certificates = bundleCertificates();
            const root = findByCommonName(certificates, 'AC RAIZ DNIE 2');
            const subordinate = findByCommonName(certificates, commonName);

            expect(root).toBeDefined();
            expect(subordinate).toBeDefined();
            expect(subordinate!.ca).toBe(true);
            expect(subordinate!.verify(root!.publicKey)).toBe(true);
        }
    );
});
