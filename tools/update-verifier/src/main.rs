use std::{env, fs, process::ExitCode};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use minisign_verify::{PublicKey, Signature};

fn verify() -> Result<(), Box<dyn std::error::Error>> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let [installer, signature_file, version, key] = args.as_slice() else {
        return Err("Expected an installer, signature file, version, and public key".into());
    };
    let key = String::from_utf8(STANDARD.decode(key.trim())?)?;
    let signature = fs::read_to_string(signature_file)?;
    let signature = String::from_utf8(STANDARD.decode(signature.trim())?)?;
    let signature = Signature::decode(&signature)?;
    PublicKey::decode(&key)?.verify(&fs::read(installer)?, &signature, true)?;

    // The signed comment binds the installer bytes to the advertised version.
    let signed_version = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"));
    if signed_version.map(|value| value.trim_start_matches('v')) != Some(version.as_str()) {
        return Err("Installer signature has a missing or different version".into());
    }
    Ok(())
}

fn main() -> ExitCode {
    match verify() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Update signature verification failed: {error}");
            ExitCode::FAILURE
        }
    }
}
