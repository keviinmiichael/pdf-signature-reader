import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { embedSignature } from '../test/fixtures/signedPdf';

const OUTPUT_DIRECTORY = path.join(__dirname, '..', 'test', 'fixtures', 'pdfs');

function runOpenssl(args: string[], workingDirectory: string): void {
    const result = spawnSync('openssl', args, { cwd: workingDirectory, encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(`openssl failed: ${result.stderr}`);
    }
}

function createFixture(outputName: string, keyArgs: string[], signArgs: string[]): void {
    const workingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'unsupported-fixture-'));
    try {
        runOpenssl(
            ['req', '-x509', '-newkey', ...keyArgs, '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '36500', '-nodes', '-subj', '/CN=Unsupported Algorithm Signer'],
            workingDirectory
        );
        const pdf = embedSignature(signedData => {
            fs.writeFileSync(path.join(workingDirectory, 'data.bin'), signedData);
            runOpenssl(
                ['cms', '-sign', '-binary', '-in', 'data.bin', '-signer', 'cert.pem', '-inkey', 'key.pem', '-outform', 'DER', '-md', 'sha256', '-nosmimecap', '-out', 'signature.der', ...signArgs],
                workingDirectory
            );
            return fs.readFileSync(path.join(workingDirectory, 'signature.der'));
        });
        fs.writeFileSync(path.join(OUTPUT_DIRECTORY, outputName), pdf);
    } finally {
        fs.rmSync(workingDirectory, { recursive: true, force: true });
    }
}

fs.mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
createFixture('ecdsa-signature.pdf', ['ec', '-pkeyopt', 'ec_paramgen_curve:P-256'], []);
createFixture('rsa-pss-signature.pdf', ['rsa:2048'], ['-keyopt', 'rsa_padding_mode:pss']);

function createEcIssuedLeafFixture(): void {
    const workingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-issuer-fixture-'));
    try {
        runOpenssl(
            ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-keyout', 'ca-key.pem', '-out', 'ca.pem', '-days', '36500', '-nodes', '-subj', '/CN=EC Issuer CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign'],
            workingDirectory
        );
        runOpenssl(['req', '-newkey', 'rsa:2048', '-keyout', 'leaf-key.pem', '-out', 'leaf.csr', '-nodes', '-subj', '/CN=RSA Signer Issued By EC CA'], workingDirectory);
        runOpenssl(['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-CAcreateserial', '-out', 'leaf.pem', '-days', '36500', '-sha256'], workingDirectory);
        const pdf = embedSignature(signedData => {
            fs.writeFileSync(path.join(workingDirectory, 'data.bin'), signedData);
            runOpenssl(
                ['cms', '-sign', '-binary', '-in', 'data.bin', '-signer', 'leaf.pem', '-inkey', 'leaf-key.pem', '-outform', 'DER', '-md', 'sha256', '-nosmimecap', '-out', 'signature.der'],
                workingDirectory
            );
            return fs.readFileSync(path.join(workingDirectory, 'signature.der'));
        });
        fs.writeFileSync(path.join(OUTPUT_DIRECTORY, 'ec-issued-leaf.pdf'), pdf);
        fs.copyFileSync(path.join(workingDirectory, 'ca.pem'), path.join(OUTPUT_DIRECTORY, 'ec-issuer-ca.pem'));
    } finally {
        fs.rmSync(workingDirectory, { recursive: true, force: true });
    }
}

createEcIssuedLeafFixture();
