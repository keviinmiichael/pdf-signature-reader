import fs from 'fs';
import path from 'path';
import { X509Certificate } from 'crypto';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';

const SPAIN_TSL_URL = 'https://tsl.digital.gob.es/TSL.xml';
const EU_LOTL_URL = 'https://ec.europa.eu/tools/lotl/eu-lotl.xml';
const TSL_NAMESPACE = 'http://uri.etsi.org/02231/v2#';
const XMLDSIG_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const QUALIFIED_CA_SERVICE_TYPE = 'http://uri.etsi.org/TrstSvc/Svctype/CA/QC';
const GRANTED_STATUS = 'http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/granted';
const SPAIN_TERRITORY = 'ES';

// Services identified by their root CA cover every subordinate CA under it, but the list only carries the root.
// Signatures that embed only the signer certificate need the subordinate in the store to build a path.
const SUBORDINATE_CA_URLS = [
    'http://pki.policia.es/dnie/certs/AC004.crt',
    'http://pki.policia.es/dnie/certs/AC005.crt',
    'http://pki.policia.es/dnie/certs/AC006.crt',
];

interface ServiceCertificate {
    serviceName: string;
    certificate: X509Certificate;
}

function parseXml(xml: string): Document {
    return new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document;
}

function childElements(parent: Element, localName: string): Element[] {
    return Array.from(parent.childNodes).filter(
        (node): node is Element => node.nodeType === 1 && (node as Element).localName === localName
    );
}

function descendantElements(parent: Element | Document, localName: string): Element[] {
    return Array.from(parent.getElementsByTagNameNS(TSL_NAMESPACE, localName));
}

function textOf(parent: Element, localName: string): string {
    return (descendantElements(parent, localName)[0]?.textContent ?? '').trim();
}

function toPem(base64Certificate: string): string {
    const body = base64Certificate.replace(/\s+/g, '').match(/.{1,64}/g)!.join('\n');
    return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}

function normalizeBase64(base64Certificate: string): string {
    return base64Certificate.replace(/\s+/g, '');
}

function verifyXmlSignature(xml: string, document: Document): string {
    const signatureNode = document.getElementsByTagNameNS(XMLDSIG_NAMESPACE, 'Signature')[0];
    if (!signatureNode) {
        throw new Error('The trusted list has no XML signature');
    }
    const embeddedCertificate = signatureNode.getElementsByTagNameNS(XMLDSIG_NAMESPACE, 'X509Certificate')[0]?.textContent;
    if (!embeddedCertificate) {
        throw new Error('The XML signature does not embed the signer certificate');
    }
    const signedXml = new SignedXml({ publicCert: toPem(embeddedCertificate) });
    signedXml.loadSignature(signatureNode as any);
    if (!signedXml.checkSignature(xml)) {
        throw new Error(`XML signature is invalid: ${JSON.stringify(signedXml.getSignedReferences?.() ?? [])}`);
    }
    return normalizeBase64(embeddedCertificate);
}

function authorisedSignerCertificates(lotl: Document): string[] {
    const pointers = descendantElements(lotl, 'OtherTSLPointer').filter(
        pointer => textOf(pointer, 'SchemeTerritory') === SPAIN_TERRITORY
    );
    return pointers.flatMap(pointer =>
        descendantElements(pointer, 'X509Certificate').map(node => normalizeBase64(node.textContent ?? ''))
    );
}

function extractQualifiedCaCertificates(tsl: Document): ServiceCertificate[] {
    const services = descendantElements(tsl, 'TSPService');
    const found: ServiceCertificate[] = [];
    for (const service of services) {
        const information = childElements(service, 'ServiceInformation')[0];
        if (!information) continue;
        const serviceType = textOf(information, 'ServiceTypeIdentifier');
        const serviceStatus = childElements(information, 'ServiceStatus')[0]?.textContent?.trim();
        if (serviceType !== QUALIFIED_CA_SERVICE_TYPE || serviceStatus !== GRANTED_STATUS) continue;
        const serviceName = textOf(childElements(information, 'ServiceName')[0] ?? information, 'Name');
        for (const identity of childElements(information, 'ServiceDigitalIdentity')) {
            for (const certificateNode of descendantElements(identity, 'X509Certificate')) {
                try {
                    found.push({
                        serviceName,
                        certificate: new X509Certificate(toPem(certificateNode.textContent ?? '')),
                    });
                } catch (error) {
                    console.warn(`Skipping an unparseable certificate of service "${serviceName}"`);
                }
            }
        }
    }
    return found;
}

async function download(url: string): Promise<string> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Download of ${url} failed with status ${response.status}`);
    }
    return response.text();
}

async function downloadCertificate(url: string): Promise<X509Certificate> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Download of ${url} failed with status ${response.status}`);
    }
    return new X509Certificate(Buffer.from(await response.arrayBuffer()));
}

async function subordinateCaCertificates(listed: ServiceCertificate[]): Promise<ServiceCertificate[]> {
    const subordinates: ServiceCertificate[] = [];
    for (const url of SUBORDINATE_CA_URLS) {
        const certificate = await downloadCertificate(url);
        if (!certificate.ca) {
            throw new Error(`${url} is not a CA certificate`);
        }
        if (new Date(certificate.validTo) <= new Date()) {
            throw new Error(`${url} has expired`);
        }
        const issuer = listed.find(
            entry => entry.certificate.subject === certificate.issuer && certificate.verify(entry.certificate.publicKey)
        );
        if (!issuer) {
            throw new Error(`${url} is not signed by a certificate of the trusted list`);
        }
        subordinates.push({ serviceName: `${issuer.serviceName} (subordinate CA from ${url})`, certificate });
    }
    return subordinates;
}

async function main(): Promise<void> {
    const outputPath = process.argv[2] ?? path.join(__dirname, '..', 'trust', 'es-tsl-qc.pem');

    const tslXml = await download(SPAIN_TSL_URL);
    const tsl = parseXml(tslXml);
    const signerCertificate = verifyXmlSignature(tslXml, tsl);

    const lotlXml = await download(EU_LOTL_URL);
    const lotl = parseXml(lotlXml);
    verifyXmlSignature(lotlXml, lotl);
    if (!authorisedSignerCertificates(lotl).includes(signerCertificate)) {
        throw new Error('The Spanish trusted list signer is not the one published in the EU list of lists');
    }

    const root = tsl.documentElement;
    const sequenceNumber = textOf(root, 'TSLSequenceNumber');
    const issueDate = textOf(root, 'ListIssueDateTime');
    const nextUpdate = textOf(root, 'NextUpdate');

    const listed = extractQualifiedCaCertificates(tsl);
    const subordinates = await subordinateCaCertificates(listed);

    const byFingerprint = new Map<string, ServiceCertificate>();
    for (const entry of [...listed, ...subordinates]) {
        byFingerprint.set(entry.certificate.fingerprint256, entry);
    }
    const entries = [...byFingerprint.entries()].sort(([left], [right]) => left.localeCompare(right));

    const lines = [
        `# Spanish trusted list (${SPAIN_TSL_URL})`,
        `# Service type: ${QUALIFIED_CA_SERVICE_TYPE}, current status: granted`,
        `# TSL sequence number: ${sequenceNumber}, issued: ${issueDate}, next update: ${nextUpdate}`,
        `# Subordinate CAs of listed root CAs, verified against them: ${subordinates.length}`,
        `# Certificates: ${entries.length}`,
        '',
    ];
    for (const [fingerprint, { serviceName, certificate }] of entries) {
        lines.push(`# ${serviceName.replace(/[\r\n]+/g, ' ')}`, `# SHA-256 ${fingerprint}`, certificate.toString().trim(), '');
    }
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, lines.join('\n'));
    console.log(`Wrote ${entries.length} certificates to ${outputPath}`);
}

main().catch(error => {
    console.error(error.message);
    process.exit(1);
});
