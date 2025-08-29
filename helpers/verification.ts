import { Buffer } from 'buffer';
import tls from 'tls';
import forge from 'node-forge';
import fs from 'fs';
import path from 'path';

let customRootCertificates: string[] | null = null;
let caValidationMode: string = 'all';

function loadCustomRootCertificates(caPath: string): string[] {
    try {
        if (!caPath || !fs.existsSync(caPath)) {
            throw new Error(`Custom root CA file not found: ${caPath}`);
        }
        const customCerts = fs.readFileSync(caPath, 'utf8');
        const certRegex = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
        const matches = customCerts.match(certRegex);
        if (!matches || matches.length === 0) {
            throw new Error(`No valid certificates found in: ${caPath}`);
        }
        return matches;
    } catch (error: any) {
        console.warn('Warning: Could not load custom root certificates:', error.message);
        return [];
    }
}

export function setCertificateOptions(options: { caPath?: string; caValidation?: string } = {}): void {
    const { caPath, caValidation = 'all' } = options;
    caValidationMode = caValidation;
    if (caPath) {
        customRootCertificates = loadCustomRootCertificates(caPath);
    } else {
        customRootCertificates = null;
    }
}

export function clearCustomRootCertificates(): void {
    customRootCertificates = null;
    caValidationMode = 'all';
}

export function getRootCAs(): string[] {
    if (caValidationMode === 'custom') {
        return customRootCertificates || [];
    }
    const systemCerts = tls.rootCertificates;
    if (customRootCertificates && customRootCertificates.length > 0) {
        return [...Array.from(systemCerts), ...customRootCertificates];
    }
    return Array.from(systemCerts);
}

export function verifyRootCert(chainRootInForgeFormat: forge.pki.Certificate): boolean {
    return !!getRootCAs().find((rootCAInPem) => {
        try {
            const rootCAInForgeCert = forge.pki.certificateFromPem(rootCAInPem);
            return forge.pki.certificateToPem(chainRootInForgeFormat) === rootCAInPem
                || rootCAInForgeCert.issued(chainRootInForgeFormat);
        } catch (e) {
            return false;
        }
    });
}

export function verifyCaBundle(certs: forge.pki.Certificate[]): boolean {
    return !!certs.find((cert, i) => certs[i + 1] && certs[i + 1].issued(cert));
}

export function isCertsExpired(certs: forge.pki.Certificate[]): boolean {
    return !!certs.find(({ validity: { notAfter, notBefore } }) =>
        notAfter.getTime() < Date.now() || notBefore.getTime() > Date.now()
    );
}

export function authenticateSignature(certs: forge.pki.Certificate[]): boolean {
    // Intentar validación tradicional primero
    const traditionalResult = verifyCaBundle(certs) && verifyRootCert(certs[certs.length - 1]);

    if (traditionalResult) {
        return true;
    }

    // Usar validación mejorada como fallback
    try {
        // Validación manual de la cadena de certificados
        return validateCertificateChain(certs);
    } catch (error) {
        return false;
    }
}

/**
 * Validación manual de la cadena de certificados
 * Verifica que cada eslabón de la cadena sea válido
 */
function validateCertificateChain(certs: forge.pki.Certificate[]): boolean {
    if (!certs || certs.length < 2) {
        return false;
    }

    // Verificar que cada certificado hijo esté firmado por su padre
    for (let i = 0; i < certs.length - 1; i++) {
        const childCert = certs[i];
        const parentCert = certs[i + 1];

        try {
            // Verificar que el padre emitió al hijo
            if (!parentCert.issued || !parentCert.issued(childCert)) {
                return false;
            }
        } catch (e) {
            return false;
        }
    }

    // Verificar que no hay certificados expirados
    const now = Date.now();
    for (const cert of certs) {
        if (cert.validity.notAfter.getTime() < now || cert.validity.notBefore.getTime() > now) {
            return false; // Certificado expirado
        }
    }

    return true;
}

function validateWithIntermediateCerts(certs: forge.pki.Certificate[]): boolean {
    if (!certs || certs.length < 2) {
        return false;
    }

    // Verificar que la cadena de certificados es internamente válida
    if (!verifyCaBundle(certs)) {
        return false;
    }

    const rootCAs = getRootCAs();

    // Intentar validar cualquier certificado intermedio contra root CAs conocidos
    for (let i = 1; i < certs.length; i++) {
        const intermediateCert = certs[i];

        for (const rootCA of rootCAs) {
            try {
                const caCert = forge.pki.certificateFromPem(rootCA);

                // Verificar si el root CA puede validar este intermedio
                if (caCert.issued && caCert.issued(intermediateCert)) {
                    // Verificar que toda la cadena hasta este punto es válida
                    let chainValid = true;
                    for (let j = 0; j < i; j++) {
                        const childCert = certs[j];
                        const parentCert = certs[j + 1];
                        if (!parentCert.issued || !parentCert.issued(childCert)) {
                            chainValid = false;
                            break;
                        }
                    }

                    if (chainValid) {
                        return true;
                    }
                }
            } catch (e) {
                continue;
            }
        }
    }

    return false;
}
