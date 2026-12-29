plugins { alias(libs.plugins.android.library); alias(libs.plugins.kotlin.android); alias(libs.plugins.kotlin.compose) }
android {
 namespace = "io.theficos.spunto.core.plugins"
 compileSdk = 35
 defaultConfig { minSdk = 26 }
 compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
 kotlinOptions { jvmTarget = "17" }
 buildFeatures { compose = true }
}
dependencies {
implementation(libs.compose.foundation)
testImplementation("junit:junit:4.13.2")
implementation(platform(libs.compose.bom))
implementation(libs.compose.ui)
implementation(libs.compose.material3)
implementation(project(":core:model"))
implementation(project(":core:design"))
implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
}

tasks.withType<Test>().configureEach {
 inputs.dir(rootProject.file("../spec/fixtures")).withPathSensitivity(PathSensitivity.RELATIVE)
}
