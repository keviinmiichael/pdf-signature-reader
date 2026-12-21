import forge from 'node-forge';
import helpers from './helpers';
import extractSignature from './helpers/extractSignature';
import { getMessageFromSignature, preparePDF } from './helpers/general';

interface EntityAttribute {
    name?: string;
    type?: string;
    value: string;
}

const ORGANIZATION_IDENTIFIER_OID = '2.5.4.97';
const CERTIFICATE_POLICIES_OID = '2.5.29.32';
const QC_STATEMENTS_OID = '1.3.6.1.5.5.7.1.3';
const QC_COMPLIANCE_STATEMENT_OID = '0.4.0.1862.1.1';

interface CertificateValidity {
    notBefore: Date;
    notAfter: Date;
}

interface CertificateDetails {
    issuedBy: Record<string, string>;
    issuedTo: Record<string, string>;
    validityPeriod: string;
    pemCertificate: string;
    policyOids: string[];
    qcCompliance: boolean;
}

function mapEntityAtrributes(attrs: EntityAttribute[]): Record<string, string> {
    return attrs.reduce((agg, { name, type, value }) => {
        if (type === ORGANIZATION_IDENTIFIER_OID) {
            agg.organizationIdentifier = value;
            return agg;
        }
        if (!name) return agg;
        agg[name] = value;
        return agg;
    }, {} as Record<string, string>);
}

function getExtensionNodes(cert: any, extensionId: string): forge.asn1.Asn1[] {
    const extension = cert.getExtension({ id: extensionId });
    if (!extension) return [];
    try {
        return forge.asn1.fromDer(extension.value).value as forge.asn1.Asn1[];
    } catch (error) {
        return [];
    }
}

function getPolicyOids(cert: any): string[] {
    return getExtensionNodes(cert, CERTIFICATE_POLICIES_OID).map(policy =>
        forge.asn1.derToOid((policy.value as forge.asn1.Asn1[])[0].value as string)
    );
}

function hasQcCompliance(cert: any): boolean {
    return getExtensionNodes(cert, QC_STATEMENTS_OID).some(
        statement =>
            forge.asn1.derToOid((statement.value as forge.asn1.Asn1[])[0].value as string) === QC_COMPLIANCE_STATEMENT_OID
    );
}

function extractSingleCertificateDetails(cert: any): CertificateDetails {
    const { issuer, subject, validity } = cert;
    let validityPeriod = '';
    if (validity && validity.notBefore && validity.notAfter) {
        const start = validity.notBefore instanceof Date ? validity.notBefore.toISOString().slice(0, 10) : String(validity.notBefore);
        const end = validity.notAfter instanceof Date ? validity.notAfter.toISOString().slice(0, 10) : String(validity.notAfter);
        validityPeriod = `${start} a ${end}`;
    }
    return {
        issuedBy: mapEntityAtrributes(issuer.attributes),
        issuedTo: mapEntityAtrributes(subject.attributes),
        validityPeriod,
        pemCertificate: forge.pki.certificateToPem(cert),
        policyOids: getPolicyOids(cert),
        qcCompliance: hasQcCompliance(cert),
    };
}

export function extractCertificatesDetails(certs: any[]): (CertificateDetails & { clientCertificate?: boolean })[] {
    const result = new Array(certs.length);

    for (let i = 0; i < certs.length; i++) {
        const cert = extractSingleCertificateDetails(certs[i]);

        if (i === 0) {
            result[i] = {
                clientCertificate: true,
                ...cert,
            };
        } else {
            result[i] = cert;
        }
    }

    return result;
}

export function getCertificatesInfoFromPDF(pdf: Buffer | string): (CertificateDetails & { clientCertificate?: boolean })[][] {
    const pdfBuffer = preparePDF(pdf);
    const { signatureStr } = extractSignature(pdfBuffer);

    const result = new Array(signatureStr.length);

    for (let i = 0; i < signatureStr.length; i++) {
        const { certificates } = getMessageFromSignature(signatureStr[i]);
        result[i] = extractCertificatesDetails(certificates);
    }

    return result;
}
