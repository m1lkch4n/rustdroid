package dev.horizonlauncher.app.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ModCatalogTest {
    private val sha64 = "a".repeat(64)
    private val sha128 = "b".repeat(128)

    private val horizonIndex = """
        {
          "schema": 1,
          "projects": [
            {
              "id": "cool_mod", "kind": "mod", "name": "Cool Mod", "summary": "Adds cool blocks",
              "authors": ["Alice"], "license": "MIT", "source": "https://github.com/a/cool",
              "downloads": 120, "tags": ["decor"], "categories": ["utility"],
              "versions": [
                {"version": "0.2.0", "game": "26.4.1", "api": "0.2", "side": "both",
                 "capabilities": ["registries"],
                 "file": {"name": "cool_mod-0.2.0.hmod", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/cool_mod-0.2.0/cool_mod.hmod",
                          "size": 123, "sha256": "$sha64"}},
                {"version": "0.1.0", "game": "26.3", "api": "0.2", "side": "both",
                 "capabilities": ["registries"],
                 "file": {"name": "cool_mod-0.1.0.hmod", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/cool_mod-0.1.0/cool_mod.hmod",
                          "size": 100, "sha256": "$sha64"}}
              ]
            },
            {
              "id": "zoom_mod", "kind": "native-mod", "name": "Zoom Mod", "summary": "Zoom in",
              "authors": ["Bob"], "downloads": 900, "categories": ["utility"],
              "versions": [
                {"version": "1.0.0", "game": "26.3", "api": "native-1/x/y",
                 "capabilities": ["native"],
                 "file": {"name": "zoom_mod-1.0.0.hnmod", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/zoom_mod-1.0.0/zoom_mod.hnmod",
                          "size": 42, "sha256": "$sha64"}}
              ]
            },
            {
              "id": "revoked_mod", "kind": "mod", "name": "Revoked", "summary": "bad",
              "versions": [
                {"version": "1.0.0", "game": "26.3", "capabilities": ["registries"],
                 "file": {"name": "revoked_mod.hmod", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/revoked_mod-1.0.0/revoked_mod.hmod",
                          "size": 10, "sha256": "$sha64"}}
              ]
            },
            {
              "id": "clean_pack", "kind": "resourcepack", "name": "Clean Pack", "summary": "Clean textures",
              "authors": ["Carol"], "downloads": 50,
              "versions": [
                {"version": "1.0.0", "game": "26.3", "capabilities": ["registries"],
                 "file": {"name": "clean_pack.zip", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/clean_pack-1.0.0/clean_pack.zip",
                          "size": 200, "sha256": "$sha64"}}
              ]
            },
            {
              "id": "old_mod", "kind": "mod", "name": "Old Mod", "summary": "26.2 only",
              "versions": [
                {"version": "1.0.0", "game": "26.2", "capabilities": ["registries"],
                 "file": {"name": "old_mod.hmod", "url": "https://github.com/horizon-rust/horizon-mods/releases/download/old_mod-1.0.0/old_mod.hmod",
                          "size": 10, "sha256": "$sha64"}}
              ]
            }
          ],
          "revoked": [{"id": "revoked_mod", "reason": "bad"}]
        }
    """.trimIndent()

    @Test
    fun horizonSearchFiltersKindsGameAndRevokedAndMarksNativeNotInstallable() {
        val mods = ModCatalog.searchHorizon(horizonIndex, "", "mod")
        assertEquals(listOf("cool_mod", "zoom_mod"), mods.map { it.id })
        val zoom = mods.first { it.id == "zoom_mod" }
        assertFalse(zoom.installable)
        assertEquals("NATIVE // NEEDS COMPILE SERVICE", zoom.reason)
        val cool = mods.first { it.id == "cool_mod" }
        assertTrue(cool.installable)
        assertEquals("0.2.0", cool.version)
        assertEquals("cool_mod.hmod", cool.fileName)

        val query = ModCatalog.searchHorizon(horizonIndex, "decor", "mod")
        assertEquals(listOf("cool_mod"), query.map { it.id })
        assertTrue(ModCatalog.searchHorizon(horizonIndex, "nothing-matches", "mod").isEmpty())

        val packs = ModCatalog.searchHorizon(horizonIndex, "", "resourcepack")
        assertEquals(listOf("clean_pack"), packs.map { it.id })
        assertEquals("clean_pack.zip", packs[0].fileName)
    }

    @Test
    fun horizonResolvePicksRequestedVersionAndRefusesNativeOrRevoked() {
        val spec = ModCatalog.resolveHorizonInstall(horizonIndex, "cool_mod", "mod", "0.1.0")
        assertEquals("HORIZON", spec.source)
        assertEquals("0.1.0", spec.version)
        assertEquals(100L, spec.size)
        assertEquals(sha64, spec.sha256)
        assertEquals("cool_mod.hmod", spec.fileName)
        assertTrue(ModCatalog.allowedDownloadUrl(spec.url, "HORIZON"))

        val latest = ModCatalog.resolveHorizonInstall(horizonIndex, "cool_mod", "mod", null)
        assertEquals("0.2.0", latest.version)

        val pack = ModCatalog.resolveHorizonInstall(horizonIndex, "clean_pack", "resourcepack", null)
        assertEquals("clean_pack.zip", pack.fileName)

        assertThrows(CatalogException::class.java) {
            ModCatalog.resolveHorizonInstall(horizonIndex, "zoom_mod", "mod", null)
        }
        assertThrows(CatalogException::class.java) {
            ModCatalog.resolveHorizonInstall(horizonIndex, "revoked_mod", "mod", null)
        }
        assertThrows(CatalogException::class.java) {
            ModCatalog.resolveHorizonInstall(horizonIndex, "cool_mod", "resourcepack", null)
        }
    }

    @Test
    fun modrinthSearchAndVersionResolveRequireAllowedHostsAndSha512() {
        val search = """
            {"hits":[
              {"project_id":"r4GILswZ","slug":"faithful-64x","title":"Faithful 64x",
               "description":"High resolution textures","author":"Faithful Team","downloads":123456}
            ]}
        """.trimIndent()
        val entries = ModCatalog.searchModrinth(search, "faithful")
        assertEquals(1, entries.size)
        assertEquals("MODRINTH", entries[0].source)
        assertEquals("resourcepack", entries[0].kind)
        assertEquals("r4GILswZ", entries[0].id)
        assertEquals("r4gilswz.zip", entries[0].fileName)

        val versions = """
            [
              {"id":"v1","version_number":"1.0.0","game_versions":["26.3"],"loaders":["minecraft"],
               "files":[{"filename":"Faithful 64x - 26.3.zip","url":"https://cdn.modrinth.com/data/r4GILswZ/versions/v1/Faithful%2064x.zip",
                         "size": 13116019,"hashes":{"sha1":"${"c".repeat(40)}","sha512":"$sha128"}}]},
              {"id":"v2","version_number":"0.9.0","game_versions":["26.2"],"loaders":["minecraft"],
               "files":[{"filename":"old.zip","url":"https://cdn.modrinth.com/data/r4GILswZ/versions/v2/old.zip",
                         "size": 10,"hashes":{"sha512":"$sha128"}}]}
            ]
        """.trimIndent()
        val spec = ModCatalog.resolveModrinthVersion(versions, "r4GILswZ")
        assertEquals("MODRINTH", spec.source)
        assertEquals("1.0.0", spec.version)
        assertEquals(sha128, spec.sha512)
        assertEquals("r4gilswz.zip", spec.fileName)
        assertTrue(ModCatalog.allowedDownloadUrl(spec.url, "MODRINTH"))

        val evil = versions.replace("https://cdn.modrinth.com/", "https://evil.example/")
        assertThrows(CatalogException::class.java) {
            ModCatalog.resolveModrinthVersion(evil, "r4GILswZ")
        }
        assertFalse(ModCatalog.allowedDownloadUrl("https://github.com.evil/x", "HORIZON"))
        assertFalse(ModCatalog.allowedDownloadUrl("http://cdn.modrinth.com/data/x", "MODRINTH"))
        assertTrue(ModCatalog.allowedDownloadUrl("https://github.com/horizon-rust/horizon-mods/releases/download/x/y.hmod", "HORIZON"))
        assertTrue(
            ModCatalog.allowedRedirectUrl(
                "https://release-assets.githubusercontent.com/github-production-release-asset/1/2",
                "HORIZON",
            ),
        )
        assertFalse(ModCatalog.allowedDownloadUrl("https://release-assets.githubusercontent.com/x", "HORIZON"))
        assertFalse(ModCatalog.allowedRedirectUrl("https://evil.example/x", "HORIZON"))
    }

    @Test
    fun safeProjectFileAndSearchUrlAreBounded() {
        assertEquals("cool_mod.hmod", ModCatalog.safeProjectFile("Cool_Mod!", "hmod"))
        assertEquals("content.zip", ModCatalog.safeProjectFile("../../", "zip"))
        assertTrue(ModCatalog.modrinthSearchUrl("faithful 32x").contains("project_type%3Aresourcepack"))
        assertTrue(ModCatalog.modrinthSearchUrl("faithful 32x").contains("versions%3A26.3"))
        assertTrue(ModCatalog.allowedRequestUrl(ModCatalog.HORIZON_INDEX_URL))
        assertFalse(ModCatalog.allowedRequestUrl("https://evil.example/index.json"))
    }
}
