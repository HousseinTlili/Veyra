use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use veyra_desktop_lib::DirectoryListing;
use veyra_desktop_lib::search_index::{
    SearchQueryRequest, index_directory_blocking, query_index_at,
};
use veyra_desktop_lib::storage_intel::{
    analyze_folder_space_at, find_exact_duplicates_at, scan_cleanup_candidates_at,
};

struct TempBenchDir(PathBuf);

impl TempBenchDir {
    fn new(label: &str) -> Self {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "veyra-bench-{label}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create bench dir");
        Self(path)
    }
}

impl Drop for TempBenchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn percentile(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * pct).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn main() {
    let bench_root = TempBenchDir::new("suite");
    let flat_10k = bench_root.0.join("flat_10k");
    let tree_100k = bench_root.0.join("tree_100k");
    let db_path = bench_root.0.join("bench_search.sqlite3");

    fs::create_dir_all(&flat_10k).expect("create flat_10k");
    fs::create_dir_all(&tree_100k).expect("create tree_100k");

    println!("=== Veyra Synthetic Benchmark Harness ===");
    println!("Temp root: {}", bench_root.0.display());

    // 1. Create 10,000-file flat directory
    let t_create_10k = Instant::now();
    for i in 0..10_000_u32 {
        let p = flat_10k.join(format!("item_{i:05}.txt"));
        let mut f = File::create(p).expect("create flat entry");
        f.write_all(b"veyra-flat-fixture").expect("write flat entry");
    }
    println!(
        "[Setup] Created 10,000 flat files in {:.1} ms",
        t_create_10k.elapsed().as_secs_f64() * 1000.0
    );

    // Measure cold and warm DirectoryListing::open enumeration (first 200 + full 10,000)
    for pass in ["Cold", "Warm"] {
        let t_open = Instant::now();
        let mut listing = DirectoryListing::open(&flat_10k).expect("open flat_10k");
        let mut count = 0usize;
        let mut first_200_ms = 0.0;
        while let Some(res) = listing.next() {
            res.expect("read dir entry");
            count += 1;
            if count == 200 {
                first_200_ms = t_open.elapsed().as_secs_f64() * 1000.0;
            }
        }
        let full_ms = t_open.elapsed().as_secs_f64() * 1000.0;
        println!(
            "[Enum 10k - {pass}] entries={count}, first_200={first_200_ms:.2} ms, full={full_ms:.2} ms"
        );
    }

    // 2. Create 100,000-file tree (100 dirs x 1,000 files) + 2 duplicate pairs + 1 synthetic node_modules
    let t_create_100k = Instant::now();
    for d in 0..100_u32 {
        let dir = tree_100k.join(format!("dept_{d:03}"));
        fs::create_dir_all(&dir).expect("create dept dir");
        for f_idx in 0..1_000_u32 {
            let ext = match f_idx % 5 {
                0 => "txt",
                1 => "md",
                2 => "rs",
                3 => "json",
                _ => "log",
            };
            let file_path = dir.join(format!("doc_{d:03}_{f_idx:04}.{ext}"));
            let mut file = File::create(file_path).expect("create 100k file");
            if d == 42 && f_idx == 777 {
                file.write_all(b"needle_quarterly_financial_summary_payload")
                    .expect("write needle");
            } else {
                file.write_all(b"benchmark_fixture_entry").expect("write small file");
            }
        }
    }
    // Add 2 exact duplicate pairs (>2 KB) and 1 synthetic node_modules folder for Phase E scan
    let dup_payload = vec![0x5A_u8; 4096];
    fs::write(tree_100k.join("archive_a.bin"), &dup_payload).expect("write dup a");
    fs::write(tree_100k.join("archive_b.bin"), &dup_payload).expect("write dup b");
    let synth_nm = tree_100k.join("app").join("node_modules").join("pkg");
    fs::create_dir_all(&synth_nm).expect("create synth node_modules");
    fs::write(synth_nm.join("index.js"), vec![0x33_u8; 8192]).expect("write node_modules js");

    println!(
        "[Setup] Created 100,003-file nested tree in {:.2} s",
        t_create_100k.elapsed().as_secs_f64()
    );

    let cancel = AtomicBool::new(false);
    let pause = AtomicBool::new(false);

    // Benchmark SQLite FTS5 trigram indexing over 100k tree
    let t_index = Instant::now();
    let indexed_scope =
        index_directory_blocking(&db_path, &tree_100k, &cancel, &pause).expect("index 100k tree");
    let index_secs = t_index.elapsed().as_secs_f64();
    let throughput = indexed_scope.entry_count as f64 / index_secs.max(0.001);
    println!(
        "[Search Index 100k] entries={}, duration={:.2} s, throughput={:.0} entries/s",
        indexed_scope.entry_count, index_secs, throughput
    );

    // Benchmark cold + 20 warm FTS5 queries
    let t_cold_q = Instant::now();
    let cold_hit = query_index_at(
        &db_path,
        &SearchQueryRequest {
            query: "doc_042_0777".to_owned(),
            limit: Some(50),
            ..Default::default()
        },
    )
    .expect("cold fts5 query");
    let cold_q_ms = t_cold_q.elapsed().as_secs_f64() * 1000.0;
    println!(
        "[Search Query Cold] hits={}, latency={:.2} ms",
        cold_hit.items.len(),
        cold_q_ms
    );

    let sample_terms = [
        ("doc_001", Some("code")),
        ("doc_010", None),
        ("doc_025", Some("code")),
        ("doc_042", None),
        ("doc_099", Some("docs")),
        ("0052", Some("code")),
        ("0123", Some("code")),
        ("0457", None),
        ("0777", Some("code")),
        ("0998", None),
        ("dept_015", Some("code")),
        ("dept_088", None),
        ("0333", Some("code")),
        ("0612", Some("code")),
        ("doc_050_0502", Some("code")),
        ("doc_075", None),
        ("0200", Some("docs")),
        ("0800", None),
        ("archive_a", None),
        ("doc_000", Some("code")),
    ];
    let mut latencies_ms = Vec::with_capacity(sample_terms.len());
    for (term, cat) in sample_terms {
        let t_q = Instant::now();
        let res = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: term.to_owned(),
                category: cat.map(|s| s.to_owned()),
                limit: Some(60),
                ..Default::default()
            },
        )
        .expect("warm query");
        let ms = t_q.elapsed().as_secs_f64() * 1000.0;
        if res.items.is_empty() {
            eprintln!("[Warning] Query '{term}' returned 0 hits");
        }
        latencies_ms.push(ms);
    }
    latencies_ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p50 = percentile(&latencies_ms, 0.50);
    let p95 = percentile(&latencies_ms, 0.95);
    let max_q = latencies_ms.last().copied().unwrap_or(0.0);
    println!("[Search Query Warm (20 queries)] p50={p50:.2} ms, p95={p95:.2} ms, max={max_q:.2} ms");

    // Benchmark Phase E scans over 100k tree
    let space = analyze_folder_space_at(&tree_100k, &cancel).expect("space lens 100k");
    println!(
        "[Space Lens 100k] files={}, dirs={}, elapsed_ms={}",
        space.total_files, space.total_dirs, space.elapsed_ms
    );

    let cleanup = scan_cleanup_candidates_at(&tree_100k, &cancel).expect("cleanup scan 100k");
    println!(
        "[Cleanup Scan 100k] candidates={}, reclaimable_bytes={}, elapsed_ms={}",
        cleanup.candidates.len(),
        cleanup.total_reclaimable_bytes,
        cleanup.elapsed_ms
    );

    let dups = find_exact_duplicates_at(&tree_100k, 1024, &cancel).expect("dup scan 100k");
    println!(
        "[Duplicate Finder 100k] scanned_files={}, size_groups={}, partial_groups={}, confirmed_groups={}, elapsed_ms={}",
        dups.scanned_files,
        dups.size_candidate_groups,
        dups.partial_hash_groups,
        dups.confirmed_groups.len(),
        dups.elapsed_ms
    );
}
