package io.theficos.spunto.core.design

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle

/** The period belongs to the wordmark; its colour follows the resolved theme, including wallpaper colours. */
@Composable fun SpuntoWordmark(modifier:Modifier=Modifier,style:TextStyle=MaterialTheme.typography.displayLarge) {
 Text(buildAnnotatedString {
  append("spunto")
  withStyle(SpanStyle(color=MaterialTheme.colorScheme.primary)) {append(".")}
 },modifier=modifier,style=style,maxLines=1)
}
