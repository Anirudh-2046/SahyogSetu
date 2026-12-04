"""Index the reviewed TXT-only knowledge-base package using SahyogSetu's RAG stack."""

import json
import logging
import re
from pathlib import Path
from typing import Any, Dict, List

from ..document_processing.legal_chunker import LegalChunker
from ..embeddings.embedding_service import embedding_service
from ..vector.sqlite_vector_store import sqlite_vector_store

logger = logging.getLogger("sahyogsetu.ingestion.clean_text_corpus")
CORPUS_ROOT = Path(__file__).resolve().parents[2] / "knowledge_base" / "clean_kb"
CATALOG_PATH = CORPUS_ROOT / "catalog.json"
PAGE_MARKER = re.compile(r"^\s*(?:=+\s*PAGE\s+(\d+)\s*=+|\[Page\s+(\d+)\])\s*$", re.IGNORECASE)


def _read_pages(text: str) -> List[Dict[str, Any]]:
    """Split only explicit source page markers; never infer or invent page numbers."""
    pages: List[Dict[str, Any]] = []
    current_page = 1
    current_lines: List[str] = []
    saw_marker = False
    for line in text.splitlines():
        marker = PAGE_MARKER.match(line)
        if marker:
            saw_marker = True
            if current_lines:
                pages.append({"page": current_page, "text": "\n".join(current_lines), "method": "provided_txt"})
            current_page = int(marker.group(1) or marker.group(2))
            current_lines = []
        else:
            current_lines.append(line)
    if current_lines:
        pages.append({"page": current_page, "text": "\n".join(current_lines), "method": "provided_txt"})
    if not saw_marker and pages:
        pages[0]["page"] = 1
    return pages


def index_clean_text_corpus() -> Dict[str, int]:
    """Idempotently index any reviewed TXT documents missing from SQLite."""
    with CATALOG_PATH.open("r", encoding="utf-8") as handle:
        catalog = json.load(handle)["indexed_text_documents"]

    existing = {
        row["doc_id"]: row.get("sha256", "")
        for row in sqlite_vector_store.get_indexed_documents()
    }
    chunker = LegalChunker(max_chars=1200, min_chars=250)
    indexed_documents = 0
    inserted_chunks = 0
    skipped_documents = 0

    for metadata in catalog:
        doc_id = metadata["doc_id"]
        if doc_id in existing and existing[doc_id] == metadata.get("index_hash"):
            skipped_documents += 1
            continue
        if doc_id in existing:
            sqlite_vector_store.delete_document(doc_id)
        text_path = CORPUS_ROOT / metadata["archive_text_ref"].split("/02_Extracted_Text/", 1)[-1]
        text = text_path.read_text(encoding="utf-8")
        pages = _read_pages(text)
        index_metadata = dict(metadata)
        index_metadata["sha256"] = metadata.get("index_hash", metadata.get("sha256", ""))
        chunks = chunker.chunk_document(index_metadata, pages)
        if not chunks:
            logger.warning("No usable text chunks produced for doc_id=%s", doc_id)
            continue
        embeddings = embedding_service.generate_batch_embeddings(
            [chunk["embed_text"] for chunk in chunks],
            [chunk["content_hash"] for chunk in chunks],
        )
        sqlite_vector_store.insert_chunks(chunks, embeddings)
        indexed_documents += 1
        inserted_chunks += len(chunks)
        existing[doc_id] = metadata.get("index_hash", "")

    summary = {
        "documents_indexed": indexed_documents,
        "chunks_inserted": inserted_chunks,
        "documents_already_indexed": skipped_documents,
    }
    logger.info("TXT knowledge-base indexing summary: %s", summary)
    return summary
