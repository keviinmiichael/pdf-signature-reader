import { Buffer } from 'buffer';
import forge from 'node-forge';
import { VerifyPDFError, TYPE_PARSE } from '../VerifyPDFError';
import { REASONS } from '../reasons';

const RSA_PKCS1_SIGNATURE_ALGORITHM_OIDS = new Set([
    '1.2.840.113549.1.1.1',
    '1.2.840.113549.1.1.5',
    '1.2.840.113549.1.1.11',
    '1.2.840.113549.1.1.12',
    '1.2.840.113549.1.1.13',
    '1.2.840.113549.1.1.14',
]);

export interface ParsedSignedData {
    message: any;
    embeddedCertificatesDer: Buffer[];
    signatureAlgorithmOid: string;
}

export function isSupportedSignatureAlgorithm(oid: string): boolean {
    return RSA_PKCS1_SIGNATURE_ALGORITHM_OIDS.has(oid);
}

function isContextTag(node: forge.asn1.Asn1, tagNumber: number): boolean {
    return node.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && node.type === tagNumber;
}

export function parseSignedData(signature: string): ParsedSignedData {
    let contentInfo: forge.asn1.Asn1;
    let signedDataChildren: forge.asn1.Asn1[];
    let signatureAlgorithmOid: string;
    let certificatesNode: forge.asn1.Asn1 | undefined;
    try {
        contentInfo = forge.asn1.fromDer(signature, false);
        signedDataChildren = (contentInfo.value as any)[1].value[0].value;
        certificatesNode = signedDataChildren.find(node => isContextTag(node, 0));
        const signerInfosNode = signedDataChildren[signedDataChildren.length - 1];
        const signerInfo = (signerInfosNode.value as forge.asn1.Asn1[])[0].value as forge.asn1.Asn1[];
        const signatureAlgorithmIndex = isContextTag(signerInfo[3], 0) ? 4 : 3;
        signatureAlgorithmOid = forge.asn1.derToOid(
            (signerInfo[signatureAlgorithmIndex].value as forge.asn1.Asn1[])[0].value as string
        );
    } catch (error) {
        throw new VerifyPDFError('Malformed signature container', TYPE_PARSE, REASONS.SIGNATURE_UNPARSEABLE);
    }

    const certificateNodes = ((certificatesNode?.value as forge.asn1.Asn1[]) ?? []).filter(
        node => node.tagClass === forge.asn1.Class.UNIVERSAL && node.type === forge.asn1.Type.SEQUENCE
    );
    const embeddedCertificatesDer = certificateNodes.map(node =>
        Buffer.from(forge.asn1.toDer(node).getBytes(), 'binary')
    );

    if (!isSupportedSignatureAlgorithm(signatureAlgorithmOid)) {
        return { message: null, embeddedCertificatesDer, signatureAlgorithmOid };
    }

    if (certificatesNode) {
        certificatesNode.value = certificateNodes.filter(node => {
            try {
                forge.pki.certificateFromAsn1(node);
                return true;
            } catch (error) {
                return false;
            }
        });
    }
    const message = forge.pkcs7.messageFromAsn1(contentInfo);
    return { message, embeddedCertificatesDer, signatureAlgorithmOid };
}

export function getSigningTime(authenticatedAttributes: forge.asn1.Asn1[]): Date | null {
    const signingTimeAttribute = authenticatedAttributes.find(
        attribute => forge.asn1.derToOid((attribute.value as forge.asn1.Asn1[])[0].value as string) === forge.pki.oids.signingTime
    );
    if (!signingTimeAttribute) {
        return null;
    }
    const timeNode = ((signingTimeAttribute.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0];
    if (!timeNode) {
        return null;
    }
    if (timeNode.type === forge.asn1.Type.UTCTIME) {
        return forge.asn1.utcTimeToDate(timeNode.value as string);
    }
    if (timeNode.type === forge.asn1.Type.GENERALIZEDTIME) {
        return forge.asn1.generalizedTimeToDate(timeNode.value as string);
    }
    return null;
}
