# Testing PDF Digital Signatures with Vitest

This project now includes a comprehensive test suite using Vitest to validate PDF digital signatures.

## Test Structure

The main test file is `pdf-signature.test.ts` which validates all PDF files in the `CERTIFICADOS_TEST` directory using the certificates from `certs_backup/fnmt.pem`.

## Available Test Commands

- `npm test` - Run all tests once
- `npm run test:watch` - Run tests in watch mode (re-runs on file changes)
- `npm run test:ui` - Run tests with Vitest's UI interface
- `npm run test:original` - Run the original test script (`test-firma-digital.ts`)

## Test Features

### 1. Certificate Loading Validation
- Verifies that trusted certificates are properly loaded from `fnmt.pem`
- Reports the number of valid certificates found

### 2. PDF File Discovery
- Automatically discovers all PDF files in the test directory
- Validates that test files are available

### 3. Individual PDF Verification
- Tests each PDF file individually for digital signature validation
- Checks both signature verification and certificate chain authenticity
- Reports detailed results for each signature found

### 4. Summary Statistics
- Provides comprehensive statistics about the test run
- Shows total files tested, successful verifications, authentic signatures
- Lists detailed results for each PDF file

## Test Output

The tests provide detailed console output showing:
- ✅ Valid signatures with authentic certificate chains
- ❌ Invalid signatures
- 🔒 Authentic certificate chains
- ⚠️ Issues or warnings
- 📊 Summary statistics

## Example Output

```
✅ Loaded 21 trusted certificates from ./certs_backup/fnmt.pem
✅ Found 15 PDF files in ./CERTIFICADOS_TEST

📄 Testing Verifactu_Otorgamiento_Autonomo_FirmaDNIe_acrobat_signed.pdf
   Signature #1: ✅ VALID | Chain: 🔒 AUTHENTIC

📊 VERIFICATION SUMMARY:
   📄 Total PDFs tested: 15
   ✅ Successfully verified: 15
   🔒 Authentic signatures: 15
   📝 PDFs with signatures: 15
```

## Configuration

The test configuration is in `vitest.config.ts`:
- 30-second timeout for PDF verification operations
- Node.js environment
- Global test functions available

## Dependencies

The test suite uses:
- **Vitest** - Modern testing framework
- **@vitest/ui** - Optional UI interface for tests
- **TypeScript** - Type safety
- **node-forge** - Certificate processing
- **fs/path** - File system operations

## Integration with CI/CD

The tests can be easily integrated into CI/CD pipelines:
```bash
npm install
npm test
```

For more verbose output or debugging, use:
```bash
npm run test:ui
```
