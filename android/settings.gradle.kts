pluginManagement {
    repositories {
        google()
        // Clean GitHub runners can hit Maven Central's per-IP rate limit.
        if (System.getenv("GITHUB_ACTIONS") == "true") {
            maven("https://maven-central.storage-download.googleapis.com/maven2")
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        if (System.getenv("GITHUB_ACTIONS") == "true") {
            maven("https://maven-central.storage-download.googleapis.com/maven2")
        }
        mavenCentral()
    }
}

rootProject.name = "spunto"
include(":app", ":core:model", ":core:design", ":core:plugins", ":data:local", ":data:sync", ":plugins:dictation", ":plugins:quick-capture", ":benchmark")
