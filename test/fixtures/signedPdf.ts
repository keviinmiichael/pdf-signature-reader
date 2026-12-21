import forge from 'node-forge';
import { Identity } from './pki';

const SIGNATURE_PLACEHOLDER_HEX_LENGTH = 20000;
const BYTE_RANGE_PLACEHOLDER = '[0 0000000000 0000000000 0000000000]';
export const SIGNED_TEXT = 'Representation document for test';

export interface SignedPdfOptions {
    signer: Identity;
    embedded: Identity[];
    signingTime?: Date | null;
}

function buildUnsignedPdf(): { pdf: string; contentsOffset: number } {
    const stream = `BT /F1 12 Tf 20 100 Td (${SIGNED_TEXT}) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /Reason (test) /ByteRange ${BYTE_RANGE_PLACEHOLDER} /Contents <${'0'.repeat(SIGNATURE_PLACEHOLDER_HEX_LENGTH)}> >>`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    offsets.forEach(offset => {
        pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return { pdf, contentsOffset: pdf.indexOf('0'.repeat(SIGNATURE_PLACEHOLDER_HEX_LENGTH)) - 1 };
}

export function embedSignature(sign: (signedData: Buffer) => Buffer): Buffer {
    const { pdf, contentsOffset } = buildUnsignedPdf();
    const contentsEnd = contentsOffset + 1 + SIGNATURE_PLACEHOLDER_HEX_LENGTH + 1;
    const byteRange = `[0 ${String(contentsOffset).padStart(10, '0')} ${String(contentsEnd).padStart(10, '0')} ${String(pdf.length - contentsEnd).padStart(10, '0')}]`;
    const pdfWithByteRange = pdf.replace(BYTE_RANGE_PLACEHOLDER, byteRange);
    const signedData = pdfWithByteRange.slice(0, contentsOffset) + pdfWithByteRange.slice(contentsEnd);

    const signatureHex = sign(Buffer.from(signedData, 'latin1')).toString('hex');
    if (signatureHex.length > SIGNATURE_PLACEHOLDER_HEX_LENGTH) {
        throw new Error('Signature does not fit in the placeholder');
    }
    const paddedSignatureHex = signatureHex.padEnd(SIGNATURE_PLACEHOLDER_HEX_LENGTH, '0');
    const signedPdf = pdfWithByteRange.slice(0, contentsOffset + 1) + paddedSignatureHex + pdfWithByteRange.slice(contentsOffset + 1 + SIGNATURE_PLACEHOLDER_HEX_LENGTH);
    return toStandaloneBuffer(Buffer.from(signedPdf, 'latin1'));
}

export function createSignedPdf(options: SignedPdfOptions): Buffer {
    const { signer, embedded, signingTime = new Date() } = options;
    return embedSignature(signedData => {
        const signedDataContainer = forge.pkcs7.createSignedData();
        signedDataContainer.content = forge.util.createBuffer(signedData.toString('latin1'), 'raw');
        embedded.forEach(identity => signedDataContainer.addCertificate(identity.certificate));
        const authenticatedAttributes: any[] = [
            { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
            { type: forge.pki.oids.messageDigest },
        ];
        if (signingTime) {
            authenticatedAttributes.push({ type: forge.pki.oids.signingTime, value: signingTime });
        }
        signedDataContainer.addSigner({
            key: signer.privateKey,
            certificate: signer.certificate,
            digestAlgorithm: forge.pki.oids.sha256,
            authenticatedAttributes,
        });
        signedDataContainer.sign({ detached: true });
        return Buffer.from(forge.asn1.toDer(signedDataContainer.toAsn1()).getBytes(), 'binary');
    });
}

// pdf2json reads the whole backing ArrayBuffer of a Buffer, so fixtures must not share one
function toStandaloneBuffer(bytes: Buffer): Buffer {
    const standalone = Buffer.allocUnsafeSlow(bytes.length);
    bytes.copy(standalone);
    return standalone;
}

export function tamperSignedText(pdf: Buffer): Buffer {
    const tampered = toStandaloneBuffer(pdf);
    const offset = tampered.indexOf(SIGNED_TEXT);
    tampered[offset] = tampered[offset] === 0x52 ? 0x72 : 0x52;
    return tampered;
}
