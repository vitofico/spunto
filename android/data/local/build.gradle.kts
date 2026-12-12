plugins { alias(libs.plugins.android.library); alias(libs.plugins.kotlin.android); alias(libs.plugins.ksp) }
android { namespace = "io.theficos.spunto.data.local"; compileSdk = 35; defaultConfig { minSdk = 26 }; compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }; kotlinOptions { jvmTarget = "17" }; testOptions { unitTests.isIncludeAndroidResources = true } }
dependencies { api(project(":core:model")); api(libs.room.runtime); implementation(libs.room.ktx); implementation(libs.commonmark); api(libs.room.paging); api(libs.androidx.paging.runtime); implementation(libs.kotlinx.coroutines.android); implementation(libs.kotlinx.serialization.json); ksp(libs.room.compiler); testImplementation(libs.junit); testImplementation(libs.robolectric); testImplementation(libs.androidx.test.core); testImplementation(libs.kotlinx.coroutines.test) }

tasks.withType<Test>().configureEach { systemProperty("spunto.fixtures",rootProject.file("../spec/fixtures").absolutePath) }

ksp { arg("room.schemaLocation", "$projectDir/schemas") }
