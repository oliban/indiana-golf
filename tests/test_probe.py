from backend.probe import summarize


def test_summarize():
    data = {
        "courses": [
            {"clubName": "Ullna GK", "courseName": "Ullna",
             "rounds": [{"date": "2025-06-01"}, {"date": "2019-05-01"}]},
        ],
        "partners": [{"name": "Anna Karlsson", "roundsTogether": 2}],
        "stats": {"totalRounds": 2, "uniqueCourses": 1, "uniqueClubs": 1,
                  "roundsPerYear": {"2019": 1, "2025": 1},
                  "mostVisited": "Ullna", "swedenCourseCount": 450,
                  "historyStartYear": 2019},
    }
    out = summarize(data)
    assert "2 ronder" in out
    assert "1 banor" in out
    assert "2019" in out          # history reaches back to
    assert "Ullna" in out
    assert "Anna Karlsson" in out
