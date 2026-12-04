"""Small smoke evaluation over real indexed TXT corpus retrieval (no live Gemini call)."""

import unittest

from backend.rag.rag_pipeline import rag_pipeline
from backend.services.ingestion.clean_text_corpus import index_clean_text_corpus


class CleanKnowledgeBaseRetrievalEvaluation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        index_clean_text_corpus()

    def test_central_explicit_section_has_matching_source_and_page(self):
        result = rag_pipeline.retrieve_for_generation(
            "What does section 39 of the MSCS Act say?", "en", "central"
        )
        self.assertEqual(result["status"], "retrieved")
        matching = [source for source in result["sources"] if source.get("section") == "Section 39" and source.get("localPdfRef")]
        self.assertTrue(matching)
        self.assertEqual(matching[0]["page"], 22)
        self.assertIn("MSCS_Act_2002_Amendment_2023.pdf", matching[0]["localPdfRef"])

    def test_punjab_omitted_section_abstains_when_no_matching_section_was_extracted(self):
        result = rag_pipeline.retrieve_for_generation(
            "What does section 67A say in the Punjab Cooperative Societies Act?", "en", "punjab"
        )
        self.assertEqual(result["status"], "no_evidence")
        self.assertEqual(result["sources"], [])

    def test_punjab_arbitration_does_not_cite_central_mscs_rules(self):
        result = rag_pipeline.retrieve_for_generation(
            "What is the process for arbitration in Punjab cooperative societies?", "en", "punjab"
        )
        self.assertEqual(result["status"], "retrieved")
        self.assertTrue(result["sources"])
        self.assertTrue(all(source["jurisdiction"] == "Punjab" for source in result["sources"]))

    def test_jammu_kashmir_section_query_uses_jk_source(self):
        result = rag_pipeline.retrieve_for_generation(
            "What is Section 3 of the Jammu and Kashmir Cooperative Societies Act about?", "en", "jk"
        )
        self.assertEqual(result["status"], "retrieved")
        self.assertTrue(any(source["jurisdiction"] == "Jk" for source in result["sources"]))


if __name__ == "__main__":
    unittest.main()
