# Publishing the research artifact on Zenodo

The paper's data-availability statement cites a Zenodo DOI. Minting it needs your
own Zenodo account, so these steps are yours; everything they need is prepared.

1. **Build the archive** from committed files only:

   ```bash
   node docs/research/aij/tools/package-artifact.mjs
   ```

   It writes `docs/research/aij/submission/effect-identity-artifact-<commit>.zip`
   (about 6 MB): `research/effect-identity/`, the manuscript sources and
   checking tools, and the MIT `LICENSE` (not the cover letter, reviewer list
   or checklist).

2. **Create the upload** at <https://zenodo.org/uploads/new> (sign in with
   GitHub or ORCID). Upload the zip.

3. **Fill the form** from `research/effect-identity/.zenodo.json`:
   resource type *Dataset*; title, description, keywords and version 1.0.0 as
   given; creator *R. M., Sivaguru* with the affiliation shown; license *MIT*;
   related identifier: the GitHub repository, relation *Is supplement to*.
   Add your ORCID if you have one.

4. **Publish**, then copy the DOI (`10.5281/zenodo.<number>`).

5. **Put the DOI in the paper.** In `docs/research/aij/manuscript.tex` replace

   ```latex
   \newcommand{\artifactdoi}{\textbf{[ZENODO DOI]}}
   ```

   with

   ```latex
   \newcommand{\artifactdoi}{\href{https://doi.org/10.5281/zenodo.<number>}{doi:10.5281/zenodo.<number>}}
   ```

   and replace `[ZENODO DOI]` in `COVER-LETTER.md` the same way. Optionally add
   `doi: 10.5281/zenodo.<number>` to `research/effect-identity/CITATION.cff`.

6. **Rebuild for submission**, which refuses to finish while the placeholder
   remains:

   ```bash
   node docs/research/aij/build.mjs --submission
   ```

Zenodo records cannot be deleted once published (only new versions added), so
check the zip contents before step 4.
