import fs from 'fs';
import tls from 'tls';
import { X509Certificate } from 'crypto';
import { REASONS, WARNINGS } from '../reasons';

const PEM_CERTIFICATE_REGEX = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const PEM_CERTIFICATE_START = '-----BEGIN CERTIFICATE-----';
const MAX_CHAIN_LENGTH = 10;

export interface TrustStoreOptions {
    caPath?: string;
    caValidation?: string;
}

export interface TrustStore {
    anchors: X509Certificate[];
    warnings: string[];
    skippedCertificates: number;
}

export interface ChainValidation {
    authenticated: boolean;
    path: X509Certificate[];
    reason?: string;
}

interface SearchOutcome {
    signatureRejected: boolean;
    algorithmUnsupported: boolean;
}

function parseCertificates(pems: string[]): { certificates: X509Certificate[]; skipped: number } {
    const certificates: X509Certificate[] = [];
    let skipped = 0;
    for (const pem of pems) {
        try {
            certificates.push(new X509Certificate(pem));
        } catch (error) {
            skipped++;
        }
    }
    return { certificates, skipped };
}

function loadCustomAnchors(caPath: string): { anchors: X509Certificate[]; warnings: string[]; skipped: number } {
    let pemText: string;
    try {
        pemText = fs.readFileSync(caPath, 'utf8');
    } catch (error) {
        return { anchors: [], warnings: [WARNINGS.TRUST_STORE_UNREADABLE], skipped: 0 };
    }
    const blocks = pemText.match(PEM_CERTIFICATE_REGEX) ?? [];
    const startMarkers = pemText.split(PEM_CERTIFICATE_START).length - 1;
    const { certificates, skipped } = parseCertificates(blocks);
    const totalSkipped = skipped + Math.max(0, startMarkers - blocks.length);
    const warnings: string[] = [];
    if (certificates.length === 0) {
        warnings.push(WARNINGS.TRUST_STORE_EMPTY);
    }
    if (totalSkipped > 0) {
        warnings.push(WARNINGS.TRUST_STORE_CERTIFICATE_UNPARSEABLE);
    }
    return { anchors: certificates, warnings, skipped: totalSkipped };
}

export function loadTrustStore(options: TrustStoreOptions = {}): TrustStore {
    const { caPath, caValidation = 'all' } = options;
    const custom = caPath
        ? loadCustomAnchors(caPath)
        : { anchors: [] as X509Certificate[], warnings: [] as string[], skipped: 0 };
    const systemAnchors =
        caValidation === 'custom' ? [] : parseCertificates(Array.from(tls.rootCertificates)).certificates;
    return {
        anchors: [...systemAnchors, ...custom.anchors],
        warnings: custom.warnings,
        skippedCertificates: custom.skipped,
    };
}

function isSameCertificate(left: X509Certificate, right: X509Certificate): boolean {
    return left.fingerprint256 === right.fingerprint256;
}

function searchTrustedPath(
    path: X509Certificate[],
    pool: X509Certificate[],
    anchors: X509Certificate[],
    outcome: SearchOutcome
): X509Certificate[] | null {
    const current = path[path.length - 1];
    if (anchors.some(anchor => isSameCertificate(anchor, current))) {
        return path;
    }
    if (path.length >= MAX_CHAIN_LENGTH) {
        return null;
    }

    const candidates = [
        ...anchors.map(certificate => ({ certificate, isAnchor: true })),
        ...pool.map(certificate => ({ certificate, isAnchor: false })),
    ].filter(
        ({ certificate }) =>
            certificate.subject === current.issuer &&
            !path.some(visited => isSameCertificate(visited, certificate))
    );

    for (const { certificate, isAnchor } of candidates) {
        if (!isAnchor && !certificate.ca) {
            continue;
        }
        let linkVerified: boolean;
        try {
            linkVerified = current.verify(certificate.publicKey);
        } catch (error) {
            outcome.algorithmUnsupported = true;
            continue;
        }
        if (!linkVerified) {
            outcome.signatureRejected = true;
            continue;
        }
        if (isAnchor) {
            return [...path, certificate];
        }
        const trustedPath = searchTrustedPath([...path, certificate], pool, anchors, outcome);
        if (trustedPath) {
            return trustedPath;
        }
    }
    return null;
}

export function validateChain(
    leaf: X509Certificate,
    pool: X509Certificate[],
    trustStore: TrustStore
): ChainValidation {
    const outcome: SearchOutcome = { signatureRejected: false, algorithmUnsupported: false };
    const trustedPath = searchTrustedPath([leaf], pool, trustStore.anchors, outcome);
    if (trustedPath) {
        return { authenticated: true, path: trustedPath };
    }
    let reason: string = REASONS.CHAIN_UNTRUSTED;
    if (outcome.signatureRejected) {
        reason = REASONS.CHAIN_SIGNATURE_INVALID;
    } else if (outcome.algorithmUnsupported) {
        reason = REASONS.UNSUPPORTED_ALGORITHM;
    }
    return { authenticated: false, path: [leaf], reason };
}

export function isCertsExpired(certs: X509Certificate[], validationTime: Date): boolean {
    const timestamp = validationTime.getTime();
    return certs.some(
        certificate =>
            new Date(certificate.validTo).getTime() < timestamp ||
            new Date(certificate.validFrom).getTime() > timestamp
    );
}
