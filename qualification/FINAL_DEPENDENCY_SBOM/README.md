# Dependency evidence scope

`build-inputs.cdx.json` is CycloneDX 1.6 metadata derived from the two npm lockfiles, Cargo.lock, copied Python build distributions and observed CPython runtime. Records include development, optional, platform-specific and potentially unused components. They are not proof that every component is bundled. The input-binding receipt records lockfile hashes.

`claude-esbuild-inputs.json` inventories the three actual Claude bundle metadata inputs. `maintenance-archive-inventory.json` reads the exact helper archive and Python module names without execution. These improve payload visibility but do not complete native DLL linkage or license attribution.

The historical maintenance-source exclusion no longer describes this delivery: this package includes the rebuilt `pi-maintenance.exe`, and SOURCE_REPAIRS.zip includes repaired maintenance files. Maintenance redistribution rights and full third-party copyright/license collection remain unresolved. CloudTools LICENSE is MIT; it does not license all bundled third-party material. PyInstaller has GPL terms with a bootloader exception; CPython and bundled native libraries require their own notices. No blanket redistribution clearance is asserted.

No authenticated vulnerability database scan, complete target-filtered binary SBOM, reproducible build, complete component-byte authentication or license audit was completed. The Tauri production build was not explicitly locked/offline; preceding native tests/direct build were. Shared toolchains and runtime dependencies make the build nonhermetic.
