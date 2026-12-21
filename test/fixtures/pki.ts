import crypto from 'crypto';
import forge from 'node-forge';

export interface Identity {
    certificate: forge.pki.Certificate;
    privateKey: forge.pki.rsa.PrivateKey;
}

export interface IdentityOptions {
    commonName: string;
    issuer?: Identity;
    isCa: boolean;
    notBefore?: Date;
    notAfter?: Date;
    serialNumber?: string;
    organizationIdentifier?: string;
    policyOids?: string[];
    qcCompliance?: boolean;
}

export interface Pki {
    root: Identity;
    intermediate: Identity;
    leaf: Identity;
}

const FAR_PAST = new Date('2000-01-01T00:00:00Z');
const FAR_FUTURE = new Date('2099-01-01T00:00:00Z');

function generateKeyPair(): { privateKey: forge.pki.rsa.PrivateKey; publicKey: forge.pki.rsa.PublicKey } {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const forgePrivateKey = forge.pki.privateKeyFromPem(privateKeyPem);
    return {
        privateKey: forgePrivateKey,
        publicKey: forge.pki.setRsaPublicKey(forgePrivateKey.n, forgePrivateKey.e),
    };
}

function encodeSequenceOfOidSequences(oids: string[]): string {
    const sequence = forge.asn1.create(
        forge.asn1.Class.UNIVERSAL,
        forge.asn1.Type.SEQUENCE,
        true,
        oids.map(oid =>
            forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
                forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(oid).getBytes()),
            ])
        )
    );
    return forge.asn1.toDer(sequence).getBytes();
}

export function createIdentity(options: IdentityOptions): Identity {
    const { commonName, issuer, isCa } = options;
    const keys = generateKeyPair();
    const certificate = forge.pki.createCertificate();
    certificate.publicKey = keys.publicKey;
    certificate.serialNumber = options.serialNumber ?? `01${crypto.randomBytes(7).toString('hex')}`;
    certificate.validity.notBefore = options.notBefore ?? FAR_PAST;
    certificate.validity.notAfter = options.notAfter ?? FAR_FUTURE;
    const subject: any[] = [
        { name: 'countryName', value: 'ES' },
        { name: 'organizationName', value: 'Test Trust Services' },
        { name: 'commonName', value: commonName },
    ];
    if (options.organizationIdentifier) {
        subject.push({ type: '2.5.4.97', value: options.organizationIdentifier });
    }
    certificate.setSubject(subject);
    certificate.setIssuer(issuer ? issuer.certificate.subject.attributes : subject);
    const extensions: any[] = [
        { name: 'basicConstraints', cA: isCa },
        isCa
            ? { name: 'keyUsage', keyCertSign: true, cRLSign: true }
            : { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
    ];
    if (options.policyOids) {
        extensions.push({ id: '2.5.29.32', value: encodeSequenceOfOidSequences(options.policyOids) });
    }
    if (options.qcCompliance) {
        extensions.push({ id: '1.3.6.1.5.5.7.1.3', value: encodeSequenceOfOidSequences(['0.4.0.1862.1.1']) });
    }
    certificate.setExtensions(extensions);
    certificate.sign(issuer ? issuer.privateKey : keys.privateKey, forge.md.sha256.create());
    return { certificate, privateKey: keys.privateKey };
}

export function createPki(
    names: { root: string; intermediate: string; leaf: string },
    leafOptions: Partial<IdentityOptions> = {}
): Pki {
    const root = createIdentity({ commonName: names.root, isCa: true });
    const intermediate = createIdentity({ commonName: names.intermediate, isCa: true, issuer: root });
    const leaf = createIdentity({ commonName: names.leaf, isCa: false, issuer: intermediate, ...leafOptions });
    return { root, intermediate, leaf };
}

export function toPem(...identities: Identity[]): string {
    return identities.map(identity => forge.pki.certificateToPem(identity.certificate)).join('\n');
}
