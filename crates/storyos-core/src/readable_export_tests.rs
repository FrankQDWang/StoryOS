use super::*;

#[test]
fn utf8_lf_profile_matches_pinned_golden_cases() {
    let golden: serde_json::Value =
        serde_json::from_str(include_str!("readable_export_utf8_lf_v1.golden.json"))
            .expect("the readable-export golden file must be JSON");
    let profile = golden["profile"].as_str().expect("profile");
    assert_eq!(profile, "storyos.readable-export.utf8-lf.v1");
    for case in golden["cases"]
        .as_array()
        .expect("golden cases must be an array")
    {
        let name = case["name"].as_str().expect("case name");
        let volumes = case["volumes"]
            .as_array()
            .expect("volumes")
            .iter()
            .map(|volume| ReadableExportVolume {
                title: volume["title"].as_str().expect("volume title").to_owned(),
                chapters: volume["chapters"]
                    .as_array()
                    .expect("chapters")
                    .iter()
                    .map(|chapter| ReadableExportChapter {
                        title: chapter["title"].as_str().expect("chapter title").to_owned(),
                        body: chapter["body"].as_str().map(str::to_owned),
                    })
                    .collect(),
            })
            .collect::<Vec<_>>();
        let rendered = render_readable_manuscript(profile, &volumes);
        assert!(
            rendered.ends_with('\n'),
            "{name} must end with one LF newline"
        );
        assert!(!rendered.contains('\r'), "{name} must not contain CR");
        assert_eq!(
            rendered,
            case["expected"].as_str().expect("expected"),
            "{name}"
        );
    }
}

// The profile v2 makes the body of each Chapter from its Blocks and the default of the Project, and keeps the
// layout of v1.
#[test]
fn utf8_lf_v2_profile_matches_pinned_golden_cases() {
    assert_matches_golden_cases(
        "storyos.readable-export.utf8-lf.v2",
        include_str!("readable_export_utf8_lf_v2.golden.json"),
    );
}

// The profile v3 has the bodies of v2, and each title as the author wrote it.
#[test]
fn utf8_lf_v3_profile_matches_pinned_golden_cases() {
    assert_matches_golden_cases(
        READABLE_EXPORT_PROFILE,
        include_str!("readable_export_utf8_lf_v3.golden.json"),
    );
}

fn assert_matches_golden_cases(profile: &str, golden: &str) {
    let golden: serde_json::Value =
        serde_json::from_str(golden).expect("the readable-export golden file must be JSON");
    assert_eq!(golden["profile"].as_str(), Some(profile));
    for case in golden["cases"].as_array().expect("golden cases") {
        let name = case["name"].as_str().expect("case name");
        let default: FirstLine =
            serde_json::from_value(case["default"].clone()).expect("default first line");
        let volumes = case["volumes"]
            .as_array()
            .expect("volumes")
            .iter()
            .map(|volume| ReadableExportVolume {
                title: volume["title"].as_str().expect("volume title").to_owned(),
                chapters: volume["chapters"]
                    .as_array()
                    .expect("chapters")
                    .iter()
                    .map(|chapter| ReadableExportChapter {
                        title: chapter["title"].as_str().expect("chapter title").to_owned(),
                        body: chapter["blocks"].as_array().map(|blocks| {
                            let blocks = blocks
                                .iter()
                                .map(|block| {
                                    let kind: ManuscriptBlockKind =
                                        serde_json::from_value(block["block_kind"].clone())
                                            .expect("block kind");
                                    let first_line: Option<FirstLine> =
                                        block.get("first_line").map(|value| {
                                            serde_json::from_value(value.clone())
                                                .expect("first line")
                                        });
                                    (kind, block["text"].as_str().expect("text"), first_line)
                                })
                                .collect::<Vec<_>>();
                            readable_chapter_body(
                                blocks
                                    .iter()
                                    .map(|(kind, text, first_line)| (kind, *text, *first_line)),
                                default,
                            )
                        }),
                    })
                    .collect(),
            })
            .collect::<Vec<_>>();
        assert_eq!(
            render_readable_manuscript(profile, &volumes),
            case["expected"].as_str().expect("expected"),
            "{name}"
        );
    }
}
