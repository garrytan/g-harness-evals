#!/bin/bash
# The stand-in grader: week-grade.py writes /logs/verifier/week-grade.json and reward.txt.
mkdir -p /logs/verifier
python3 /tests/week-grade.py || echo 0 > /logs/verifier/reward.txt
