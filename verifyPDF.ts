import { Buffer } from 'buffer';
import { X509Certificate } from 'crypto';
import { buildRobustCertificateChain } from './helpers/certsUtils';
import forge from 'node-forge';
import { VerifyPDFError } from './VerifyPDFError';
import extractSignature from './helpers/extractSignature';
import { checkForSubFilter, preparePDF } from './helpers/general';
import { parseSignedData, getSigningTime, isSupportedSignatureAlgorithm } from './helpers/cms';
import { TrustStore, loadTrustStore, validateChain, isCertsExpired } from './helpers/verification';
import { validatePdfContent } from './helpers/contentValidation';
import { extractCertificatesDetails } from './certificateDetails';
import { REASONS } from './reasons';
import { Signature, VerifyPDFResponse } from './types';

const createDigest = (
  authenticatedAttributes: any,
  digestAlgorithm: string
): { digest: string; hashAlgorithm: string } => {
  const hashAlgorithmOid = forge.asn1.derToOid(digestAlgorithm);
  const hashAlgorithm = (forge.pki.oids[hashAlgorithmOid] ?? '').toLowerCase();
  const md: any = forge.md;
  if (!md[hashAlgorithm]) {
    throw new VerifyPDFError(
      'Unsupported digest algorithm',
      VerifyPDFError.UNSUPPORTED_ALGORITHM,
      REASONS.UNSUPPORTED_ALGORITHM,
    );
  }
  const set = forge.asn1.create(
    forge.asn1.Class.UNIVERSAL,
    forge.asn1.Type.SET,
    true,
    authenticatedAttributes,
  );

  return {
    digest: md[hashAlgorithm]
      .create()
      .update(forge.asn1.toDer(set).getBytes())
      .digest()
      .getBytes(),
    hashAlgorithm
  };
};

const toX509 = (der: Buffer): X509Certificate | null => {
  try {
    return new X509Certificate(der);
  } catch (error) {
    return null;
  }
};

const forgeToX509 = (cert: forge.pki.Certificate): X509Certificate | null =>
  toX509(Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary'));

// Re-encoding a certificate parsed by forge can change its bytes and break the issuer signature check,
// so the original bytes embedded in the signature are preferred.
const findEmbeddedOriginal = (cert: forge.pki.Certificate, pool: X509Certificate[]): X509Certificate | null => {
  const serialNumber = cert.serialNumber.toLowerCase();
  const original = pool.find(
    candidate =>
      candidate.serialNumber.toLowerCase() === serialNumber &&
      new Date(candidate.validFrom).getTime() === Math.floor(cert.validity.notBefore.getTime() / 1000) * 1000 &&
      new Date(candidate.validTo).getTime() === Math.floor(cert.validity.notAfter.getTime() / 1000) * 1000
  );
  return original ?? forgeToX509(cert);
};

const verify = (
  signature: any,
  signedData: Buffer,
  signatureMeta: any,
  trustStore: TrustStore
): Signature => {
  const { message, embeddedCertificatesDer, signatureAlgorithmOid } = parseSignedData(signature);
  if (!isSupportedSignatureAlgorithm(signatureAlgorithmOid)) {
    throw new VerifyPDFError(
      'Unsupported signature algorithm',
      VerifyPDFError.UNSUPPORTED_ALGORITHM,
      REASONS.UNSUPPORTED_ALGORITHM,
    );
  }
  const certificates = message.certificates ?? [];
  const {
    rawCapture: {
      signature: sig,
      authenticatedAttributes: attrs,
      digestAlgorithm,
    },
  } = message;

  if (!attrs) {
    throw new VerifyPDFError(
      'Missing authenticated attributes',
      VerifyPDFError.VERIFY_SIGNATURE,
      REASONS.UNSUPPORTED_ALGORITHM,
    );
  }

  const { digest, hashAlgorithm } = createDigest(attrs, digestAlgorithm);
  const chainResult = buildRobustCertificateChain(certificates, sig, digest);
  const sortedCerts = chainResult.chain.map((cert: any) => cert.certificate);
  const clientCertificate = sortedCerts[0];
  if (!clientCertificate) {
    throw new VerifyPDFError(
      'Signer certificate not found',
      VerifyPDFError.VERIFY_SIGNATURE,
      REASONS.SIGNER_CERTIFICATE_MISSING,
    );
  }

  let validAuthenticatedAttributes = false;
  try {
    validAuthenticatedAttributes = clientCertificate.publicKey.verify(digest, sig);
  } catch (error) {
    validAuthenticatedAttributes = false;
  }
  if (!validAuthenticatedAttributes) {
    throw new VerifyPDFError(
      'Wrong authenticated attributes',
      VerifyPDFError.VERIFY_SIGNATURE,
      REASONS.INTEGRITY_FAILED,
    );
  }

  const messageDigestAttr = forge.pki.oids.messageDigest;
  const fullAttrDigest = attrs
    .find((attr: any) => forge.asn1.derToOid(attr.value[0].value) === messageDigestAttr);
  if (!fullAttrDigest) {
    throw new VerifyPDFError(
      'Missing message digest attribute',
      VerifyPDFError.VERIFY_SIGNATURE,
      REASONS.INTEGRITY_FAILED,
    );
  }
  const attrDigest = fullAttrDigest.value[1].value[0].value;
  const md: any = forge.md;
  const dataDigest = md[hashAlgorithm]
    .create()
    .update(signedData.toString('latin1'))
    .digest()
    .getBytes();
  const integrity = dataDigest === attrDigest;

  const signingTime = getSigningTime(attrs) ?? new Date();
  const pool = embeddedCertificatesDer
    .map(toX509)
    .filter((certificate): certificate is X509Certificate => certificate !== null);
  const leaf = findEmbeddedOriginal(clientCertificate, pool);
  if (!leaf) {
    throw new VerifyPDFError(
      'Signer certificate not found',
      VerifyPDFError.VERIFY_SIGNATURE,
      REASONS.SIGNER_CERTIFICATE_MISSING,
    );
  }
  const chainValidation = validateChain(leaf, pool, trustStore);
  const authenticity = chainValidation.authenticated;

  const embeddedChain = sortedCerts
    .map((cert: forge.pki.Certificate) => findEmbeddedOriginal(cert, pool))
    .filter((certificate: X509Certificate | null): certificate is X509Certificate => certificate !== null);
  const certificatesToCheck = new Map<string, X509Certificate>();
  for (const certificate of [...embeddedChain, ...chainValidation.path]) {
    certificatesToCheck.set(certificate.fingerprint256, certificate);
  }
  const expired = isCertsExpired([...certificatesToCheck.values()], signingTime);

  const parsedCerts = extractCertificatesDetails(sortedCerts);

  const reasons: string[] = [];
  if (!integrity) reasons.push(REASONS.INTEGRITY_FAILED);
  if (!authenticity && chainValidation.reason) reasons.push(chainValidation.reason);
  if (expired) reasons.push(REASONS.CERT_EXPIRED_AT_SIGNING);

  return {
    verified: integrity && authenticity && !expired,
    authenticity,
    integrity,
    expired,
    reasons,
    meta: {
      certs: parsedCerts,
      signatureMeta,
    },
  };
};

export default async function verifyPDF(
  pdf: Buffer | string,
  options: any = {}
): Promise<VerifyPDFResponse> {
  const trustStore = loadTrustStore(options);
  const warnings = trustStore.warnings;
  const trustStoreSkippedCertificates = trustStore.skippedCertificates;

  try {
    const pdfBuffer = preparePDF(pdf);
    checkForSubFilter(pdfBuffer);

    let contentValidationResult: any = null;
    if (options.contentValidations?.length > 0) {
      contentValidationResult = await validatePdfContent(pdfBuffer, options.contentValidations);

      if (!contentValidationResult.valid) {
        return {
          verified: false,
          authenticity: false,
          integrity: false,
          expired: false,
          signatures: [],
          contentValidation: contentValidationResult,
          reasons: [REASONS.CONTENT_VALIDATION_FAILED],
          warnings,
          trustStoreSkippedCertificates
        } as VerifyPDFResponse;
      }
    }

    const { signatureStr, signedData, signatureMeta } = extractSignature(pdfBuffer);

    const signatures: Signature[] = signedData.map((signed: Buffer, index: number) =>
      verify(signatureStr[index], signed, signatureMeta[index], trustStore)
    );

    const reasons = Array.from(new Set(signatures.flatMap(signature => signature.reasons)));
    const result: VerifyPDFResponse = {
      verified: signatures.every(s => s.verified),
      authenticity: signatures.every(s => s.authenticity),
      integrity: signatures.every(s => s.integrity),
      expired: signatures.some(s => s.expired),
      reasons,
      warnings,
      trustStoreSkippedCertificates,
      signatures
    };

    if (contentValidationResult) {
      (result as any).contentValidation = contentValidationResult;
    }

    return result;
  } catch (error: any) {
    return {
      verified: false,
      authenticity: false,
      integrity: false,
      expired: false,
      signatures: [],
      reasons: [error.reason ?? REASONS.VERIFICATION_ERROR],
      warnings,
      trustStoreSkippedCertificates,
      message: error.message,
      error
    };
  }
}
