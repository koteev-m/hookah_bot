rootProject.name = "hookah-bot"

include("backend")
include("backend:app")

// The Ktor Gradle plugin brings a Commons Lang version range onto the plugin classpath.
// Pin that classpath only, so plugin resolution does not have to list Maven Central versions.
gradle.beforeProject {
    buildscript.configurations.named("classpath") {
        resolutionStrategy.force("org.apache.commons:commons-lang3:3.22.0")
    }
}

dependencyResolutionManagement {
    repositories {
        mavenCentral()
    }
}
