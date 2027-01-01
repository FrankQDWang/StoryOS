use super::{ChapterTitle, chapter_name, chapter_titles};

#[derive(serde::Deserialize)]
struct Book {
    case: String,
    chapters: Vec<Chapter>,
}

#[derive(serde::Deserialize)]
struct Chapter {
    stored: String,
    shown: String,
    name: String,
    address: i64,
}

#[test]
fn each_book_shows_its_chapters_by_their_places() {
    let books: Vec<Book> =
        serde_json::from_str(include_str!("../../../fixtures/chapter-titles/books.json")).unwrap();

    for Book { case, chapters } in books {
        let stored = chapters.iter().map(|chapter| chapter.stored.as_str());
        let expected: Vec<ChapterTitle> = (chapters.iter())
            .map(|chapter| ChapterTitle {
                address: chapter.address,
                shown: chapter.shown.clone(),
            })
            .collect();
        assert_eq!(chapter_titles(stored), expected, "{case}");
        for chapter in &chapters {
            assert_eq!(chapter_name(&chapter.stored), chapter.name, "{case}");
        }
    }
}
